import React, { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { UnifiedTable } from '../table';
import type { UnifiedColumnDef } from '../table';
import { useConfirm } from '../ConfirmModal';
import { useToast } from '../Toast';
import { useEvent } from '../../contexts/EventContext';
import {
  adminEventPath,
  adminEventsPath,
  isAdminView,
} from '../../utils/routes';
import { formatDate, toDateOnlyString } from '../../utils/dateUtils';
import {
  Event,
  EventStatus,
  ScoreAcceptMode,
  getEventStatusClass,
  getEventStatusLabel,
  formatEventDate,
  isEventActive,
} from '../../utils/eventStatus';
import { apiFetch } from '../../utils/api';
import Modal from '../Modal';
import ActionMenu from '../ActionMenu';
import Select from '../ui/Select';
import DatePicker from '../ui/DatePicker';

interface EventFormData {
  name: string;
  description: string;
  event_date: string;
  location: string;
  seeding_rounds: number;
  min_rest_minutes: number;
  score_accept_mode: ScoreAcceptMode;
}

const defaultFormData: EventFormData = {
  name: '',
  description: '',
  event_date: '',
  location: '',
  seeding_rounds: 3,
  min_rest_minutes: 3,
  score_accept_mode: 'manual',
};

export default function EventsTab() {
  const { events, refreshEvents, selectedEvent, setSelectedEvent } = useEvent();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [showModal, setShowModal] = useState(false);
  const [editingEvent, setEditingEvent] = useState<Event | null>(null);
  const [formData, setFormData] = useState<EventFormData>(defaultFormData);
  const [saving, setSaving] = useState(false);
  const [filterStatus, setFilterStatus] = useState<EventStatus | 'all'>('all');

  const [togglingRelease, setTogglingRelease] = useState(false);

  const { confirm, ConfirmDialog } = useConfirm();
  const toast = useToast();

  const getCurrentAdminView = () => {
    const rawView = searchParams.get('view');
    return isAdminView(rawView) ? rawView : 'events';
  };

  const handleSelectEvent = (event: Event | null) => {
    setSelectedEvent(event);
    if (event) {
      navigate(adminEventPath(event.id, getCurrentAdminView()));
    } else {
      navigate(adminEventsPath(getCurrentAdminView()));
    }
  };

  // Filter events based on selected status
  const filteredEvents =
    filterStatus === 'all'
      ? events
      : events.filter((e) => e.status === filterStatus);

  const handleCreateNew = () => {
    setEditingEvent(null);
    setFormData(defaultFormData);
    setShowModal(true);
  };

  const handleEdit = (event: Event) => {
    setEditingEvent(event);
    setFormData({
      name: event.name,
      description: event.description || '',
      event_date: toDateOnlyString(event.event_date) || '',
      location: event.location || '',
      seeding_rounds: event.seeding_rounds,
      min_rest_minutes: event.min_rest_minutes,
      score_accept_mode: event.score_accept_mode ?? 'manual',
    });
    setShowModal(true);
  };

  const handleCloseModal = () => {
    setShowModal(false);
    setEditingEvent(null);
    setFormData(defaultFormData);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim()) {
      toast.error('Event name is required');
      return;
    }

    setSaving(true);
    try {
      const url = editingEvent ? `/events/${editingEvent.id}` : '/events';
      const method = editingEvent ? 'PATCH' : 'POST';

      const savedEvent = await apiFetch<Event>(url, {
        method,
        body: {
          name: formData.name.trim(),
          description: formData.description.trim() || null,
          event_date: formData.event_date || null,
          location: formData.location.trim() || null,
          seeding_rounds: formData.seeding_rounds,
          min_rest_minutes: formData.min_rest_minutes,
          score_accept_mode: formData.score_accept_mode,
        },
        fallbackError: 'Failed to save event',
      });
      toast.success(editingEvent ? 'Event updated!' : 'Event created!');
      handleCloseModal();
      await refreshEvents();

      // If this is a new event, select it
      if (!editingEvent && savedEvent.id) {
        handleSelectEvent(savedEvent);
      }
    } catch (error) {
      console.error('Error saving event:', error);
      toast.error(
        error instanceof Error ? error.message : 'Failed to save event',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleStatusChange = async (event: Event, newStatus: EventStatus) => {
    // For archiving, show confirmation
    if (newStatus === 'archived') {
      const confirmed = await confirm({
        title: 'Archive Event',
        message: `Are you sure you want to archive "${event.name}"?`,
        confirmText: 'Archive',
        confirmStyle: 'warning',
      });
      if (!confirmed) return;
    }

    try {
      await apiFetch(`/events/${event.id}`, {
        method: 'PATCH',
        body: { status: newStatus },
        fallbackError: 'Failed to update event status',
      });

      toast.success(`Event ${getEventStatusLabel(newStatus).toLowerCase()}!`);
      await refreshEvents();
    } catch (error) {
      console.error('Error updating event status:', error);
      toast.error(
        error instanceof Error ? error.message : 'Failed to update status',
      );
    }
  };

  const handleToggleResultsRelease = async (event: Event) => {
    const releasing = !event.spectator_results_released;
    setTogglingRelease(true);
    try {
      await apiFetch(`/events/${event.id}`, {
        method: 'PATCH',
        body: {
          spectator_results_released: releasing ? 1 : 0,
        },
        fallbackError: 'Failed to update release state',
      });
      toast.success(
        releasing
          ? 'Final scores released to spectators!'
          : 'Final scores hidden from spectators.',
      );
      await refreshEvents();
    } catch (error) {
      console.error('Error toggling results release:', error);
      toast.error(
        error instanceof Error
          ? error.message
          : 'Failed to toggle results release',
      );
    } finally {
      setTogglingRelease(false);
    }
  };

  const getFallbackSelectionAfterDelete = (deletedEventId: number) => {
    const remainingEvents = events.filter(
      (event) => event.id !== deletedEventId,
    );
    if (remainingEvents.length === 0) return null;

    const preferredEvent =
      remainingEvents.find((event) => isEventActive(event.status)) ||
      remainingEvents[0];
    return preferredEvent.id;
  };

  const handleDelete = async (event: Event) => {
    const isDeletingSelected = event.id === selectedEvent?.id;
    const confirmed = await confirm({
      title: 'Delete Event',
      message: isDeletingSelected
        ? `Delete "${event.name}"? This event is currently selected and your selection will move to another event (or clear if none remain).`
        : `Delete "${event.name}"? This action cannot be undone.`,
      confirmText: 'Delete',
      confirmStyle: 'danger',
    });
    if (!confirmed) return;

    try {
      await apiFetch(`/events/${event.id}`, {
        method: 'DELETE',
        fallbackError: 'Failed to delete event',
      });

      const fallbackEventId = isDeletingSelected
        ? getFallbackSelectionAfterDelete(event.id)
        : (selectedEvent?.id ?? null);
      const fallbackEvent =
        fallbackEventId == null
          ? null
          : (events.find(
              (remainingEvent) => remainingEvent.id === fallbackEventId,
            ) ?? null);

      await refreshEvents();
      handleSelectEvent(fallbackEvent);
      toast.success('Event deleted!');
    } catch (error) {
      console.error('Error deleting event:', error);
      toast.error(
        error instanceof Error ? error.message : 'Failed to delete event',
      );
    }
  };

  const getStatusActions = (event: Event) => {
    const actions: {
      label: string;
      status: EventStatus;
      className: string;
    }[] = [];

    switch (event.status) {
      case 'setup':
        actions.push({
          label: 'Start',
          status: 'active',
          className: 'btn-success',
        });
        actions.push({
          label: 'Archive',
          status: 'archived',
          className: 'btn-warning',
        });
        break;
      case 'active':
        actions.push({
          label: 'Mark Complete',
          status: 'complete',
          className: 'btn-primary',
        });
        actions.push({
          label: 'Back to Setup',
          status: 'setup',
          className: 'btn-secondary',
        });
        break;
      case 'complete':
        actions.push({
          label: 'Archive',
          status: 'archived',
          className: 'btn-warning',
        });
        actions.push({
          label: 'Reopen',
          status: 'active',
          className: 'btn-secondary',
        });
        break;
      case 'archived':
        actions.push({
          label: 'Restore',
          status: 'setup',
          className: 'btn-secondary',
        });
        break;
    }

    return actions;
  };

  // Filter out the selected event from the table list
  const otherEvents = filteredEvents.filter((e) => e.id !== selectedEvent?.id);

  const otherEventsColumns: UnifiedColumnDef<Event>[] = [
    {
      kind: 'data',
      id: 'name',
      header: { full: 'Name' },
      renderCell: (event) => (
        <>
          <strong>{event.name}</strong>
          {event.description && (
            <div
              style={{
                fontSize: '0.85rem',
                color: 'var(--secondary-color)',
                marginTop: '0.25rem',
              }}
            >
              {event.description}
            </div>
          )}
        </>
      ),
    },
    {
      kind: 'data',
      id: 'date',
      header: { full: 'Date' },
      renderCell: (event) =>
        event.event_date ? (
          formatEventDate(event.event_date)
        ) : (
          <em style={{ color: 'var(--secondary-color)' }}>Not set</em>
        ),
    },
    {
      kind: 'data',
      id: 'location',
      header: { full: 'Location' },
      renderCell: (event) =>
        event.location || (
          <em style={{ color: 'var(--secondary-color)' }}>Not set</em>
        ),
    },
    {
      kind: 'data',
      id: 'status',
      header: { full: 'Status' },
      renderCell: (event) => (
        <span
          className={`event-status-badge ${getEventStatusClass(event.status)}`}
        >
          {getEventStatusLabel(event.status)}
        </span>
      ),
    },
    {
      kind: 'data',
      id: 'seeding',
      header: { full: 'Seeding Rounds' },
      renderCell: (event) => event.seeding_rounds,
    },
    {
      kind: 'data',
      id: 'double_seeding',
      header: { full: 'Double Seeding' },
      renderCell: (event) =>
        event.double_seeding_rounds > 0
          ? `${event.double_seeding_rounds} round${event.double_seeding_rounds === 1 ? '' : 's'}`
          : 'Disabled',
    },
    {
      kind: 'data',
      id: 'created',
      header: { full: 'Created' },
      renderCell: (event) => formatDate(event.created_at),
    },
    {
      kind: 'data',
      id: 'actions',
      header: { full: 'Actions' },
      renderCell: (event) => (
        <div
          style={{
            display: 'flex',
            gap: '0.5rem',
            flexWrap: 'wrap',
          }}
        >
          <button
            className="btn btn-secondary"
            onClick={() => handleSelectEvent(event)}
            title="Select this event to work on"
          >
            Select
          </button>
          <ActionMenu
            label={`More actions for ${event.name}`}
            items={[
              { label: 'Edit', onSelect: () => handleEdit(event) },
              ...getStatusActions(event).map((action) => ({
                label: action.label,
                onSelect: () => handleStatusChange(event, action.status),
              })),
              {
                label: 'Delete',
                danger: true,
                onSelect: () => handleDelete(event),
              },
            ]}
          />
        </div>
      ),
    },
  ];

  return (
    <div>
      {/* Current Event - Prominent display */}
      {selectedEvent ? (
        <div className="card card-selected" style={{ marginBottom: '1.5rem' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              gap: '1rem',
            }}
          >
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  marginBottom: '0.25rem',
                }}
              >
                <span
                  style={{
                    fontSize: '0.7rem',
                    fontWeight: '600',
                    textTransform: 'uppercase',
                    letterSpacing: '0.05em',
                    color: 'var(--primary-color)',
                  }}
                >
                  Currently Selected
                </span>
              </div>
              <h3 style={{ margin: '0 0 0.5rem 0', fontSize: '1.5rem' }}>
                <strong>{selectedEvent.name}</strong>
              </h3>
              {selectedEvent.description && (
                <p
                  style={{
                    color: 'var(--secondary-color)',
                    margin: '0 0 0.75rem 0',
                  }}
                >
                  {selectedEvent.description}
                </p>
              )}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: '1rem',
                  fontSize: '0.9rem',
                  color: 'var(--secondary-color)',
                }}
              >
                <span>
                  <strong>Date:</strong>{' '}
                  {selectedEvent.event_date
                    ? formatEventDate(selectedEvent.event_date)
                    : 'Not set'}
                </span>
                <span>
                  <strong>Location:</strong>{' '}
                  {selectedEvent.location || 'Not set'}
                </span>
                <span>
                  <strong>Seeding Rounds:</strong>{' '}
                  {selectedEvent.seeding_rounds}
                </span>
                <span>
                  <strong>Double Seeding:</strong>{' '}
                  {selectedEvent.double_seeding_rounds > 0
                    ? `${selectedEvent.double_seeding_rounds} round${selectedEvent.double_seeding_rounds === 1 ? '' : 's'}`
                    : 'Disabled'}
                </span>
              </div>
            </div>
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'flex-end',
                gap: '0.75rem',
              }}
            >
              <span
                className={`event-status-badge ${getEventStatusClass(selectedEvent.status)}`}
                style={{ fontSize: '0.75rem', padding: '0.25rem 0.75rem' }}
              >
                {getEventStatusLabel(selectedEvent.status)}
              </span>
              <div
                style={{
                  display: 'flex',
                  gap: '0.5rem',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                }}
              >
                {getStatusActions(selectedEvent)
                  .slice(0, 1)
                  .map((action) => (
                    <button
                      key={action.status}
                      className={`btn ${action.className}`}
                      onClick={() =>
                        handleStatusChange(selectedEvent, action.status)
                      }
                    >
                      {action.label}
                    </button>
                  ))}
                <button
                  className="btn btn-secondary"
                  onClick={() => handleEdit(selectedEvent)}
                >
                  Edit
                </button>
                <ActionMenu
                  label={`More actions for ${selectedEvent.name}`}
                  items={[
                    ...getStatusActions(selectedEvent)
                      .slice(1)
                      .map((action) => ({
                        label: action.label,
                        onSelect: () =>
                          handleStatusChange(selectedEvent, action.status),
                      })),
                    {
                      label: 'Delete',
                      danger: true,
                      onSelect: () => handleDelete(selectedEvent),
                    },
                  ]}
                />
              </div>
              {selectedEvent.status === 'complete' && (
                <button
                  className={`btn ${selectedEvent.spectator_results_released ? 'btn-warning' : 'btn-success'}`}
                  onClick={() => handleToggleResultsRelease(selectedEvent)}
                  disabled={togglingRelease}
                  title={
                    selectedEvent.spectator_results_released
                      ? 'Hide final score tabs from spectators'
                      : 'Release documentation, bracket rankings, and overall scores to spectators'
                  }
                >
                  {togglingRelease
                    ? 'Updating...'
                    : selectedEvent.spectator_results_released
                      ? 'Hide Final Scores'
                      : 'Release Final Scores'}
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div
          className="card"
          style={{
            marginBottom: '1.5rem',
            border: '2px dashed var(--border-color)',
            textAlign: 'center',
            padding: '2rem',
          }}
        >
          <p style={{ color: 'var(--secondary-color)', margin: 0 }}>
            No event selected. Select an event from the list below or create a
            new one.
          </p>
        </div>
      )}

      {/* Header with create button and filter */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: '1rem',
          flexWrap: 'wrap',
          gap: '1rem',
        }}
      >
        <div>
          <h4 style={{ margin: '0 0 0.25rem 0' }}>All Events</h4>
          <p
            style={{
              margin: 0,
              fontSize: '0.85rem',
              color: 'var(--secondary-color)',
            }}
          >
            Select a different event to work on, or create a new one.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <label
              htmlFor="status-filter"
              style={{ color: 'var(--secondary-color)', fontSize: '0.9rem' }}
            >
              Filter:
            </label>
            <Select
              id="status-filter"
              value={filterStatus}
              onChange={(e) =>
                setFilterStatus(e.target.value as EventStatus | 'all')
              }
              style={{
                padding: '0.375rem 0.75rem',
                borderRadius: '0.375rem',
                border: '1px solid var(--border-color)',
                background: 'var(--card-bg)',
                color: 'var(--text-color)',
              }}
            >
              <option value="all">All Events</option>
              <option value="setup">Setup</option>
              <option value="active">Active</option>
              <option value="complete">Complete</option>
              <option value="archived">Archived</option>
            </Select>
          </div>
          <button className="btn btn-primary" onClick={handleCreateNew}>
            + Create New Event
          </button>
        </div>
      </div>

      {/* Events list (excluding currently selected) */}
      <div className="card">
        {otherEvents.length === 0 ? (
          <p style={{ color: 'var(--secondary-color)' }}>
            {events.length === 0
              ? 'No events created yet. Create your first event to get started!'
              : filterStatus === 'all'
                ? 'No other events available.'
                : `No other ${filterStatus} events found.`}
          </p>
        ) : (
          <UnifiedTable
            columns={otherEventsColumns}
            rows={otherEvents}
            getRowKey={(e) => e.id}
            headerLabelVariant="none"
          />
        )}
      </div>

      {/* Create/Edit Modal */}
      {showModal && (
        <Modal onClose={handleCloseModal} style={{ maxWidth: '600px' }}>
          <h3>{editingEvent ? 'Edit Event' : 'Create New Event'}</h3>
          <p className="modal-lead">
            {editingEvent
              ? 'Update the event details below.'
              : 'Fill in the details for your new event.'}
          </p>

          <form onSubmit={handleSubmit} className="form-stack">
            <fieldset className="form-section">
              <legend>Details</legend>
              <div className="form-group">
                <label htmlFor="event-name">Event Name *</label>
                <input
                  id="event-name"
                  type="text"
                  className="field-input"
                  value={formData.name}
                  onChange={(e) =>
                    setFormData({ ...formData, name: e.target.value })
                  }
                  placeholder="e.g., ECER 2027 Botball"
                  required
                  autoFocus
                />
              </div>

              <div className="form-group">
                <label htmlFor="event-description">Description</label>
                <textarea
                  id="event-description"
                  className="field-input"
                  rows={2}
                  value={formData.description}
                  onChange={(e) =>
                    setFormData({ ...formData, description: e.target.value })
                  }
                  placeholder="Optional description of the event"
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label id="event-date-label">Event Date</label>
                  <DatePicker
                    aria-labelledby="event-date-label"
                    value={formData.event_date}
                    onChange={(event_date) =>
                      setFormData({ ...formData, event_date })
                    }
                  />
                </div>

                <div className="form-group">
                  <label htmlFor="event-location">Location</label>
                  <input
                    id="event-location"
                    type="text"
                    className="field-input"
                    value={formData.location}
                    onChange={(e) =>
                      setFormData({ ...formData, location: e.target.value })
                    }
                    placeholder="e.g., Linz, Austria"
                  />
                </div>
              </div>
            </fieldset>

            <fieldset className="form-section">
              <legend>Match day</legend>
              <div className="form-row">
                <div className="form-group">
                  <label htmlFor="seeding-rounds">Seeding Rounds</label>
                  <input
                    id="seeding-rounds"
                    type="number"
                    className="field-input"
                    value={formData.seeding_rounds}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        seeding_rounds: parseInt(e.target.value, 10) || 3,
                      })
                    }
                    min={1}
                    max={10}
                  />
                  <small className="form-hint">Typically 3.</small>
                </div>

                <div className="form-group">
                  <label htmlFor="min-rest-minutes">
                    Minimum Rest (minutes)
                  </label>
                  <input
                    id="min-rest-minutes"
                    type="number"
                    className="field-input"
                    value={formData.min_rest_minutes}
                    onChange={(e) => {
                      const value = Number.parseInt(e.target.value, 10);
                      setFormData({
                        ...formData,
                        min_rest_minutes: Number.isNaN(value)
                          ? 0
                          : Math.max(0, value),
                      });
                    }}
                    min={0}
                    step={1}
                  />
                  <small className="form-hint">
                    Warns before calling a team that just played. 0 turns it
                    off.
                  </small>
                </div>
              </div>

              <div className="form-group">
                <label id="score-accept-mode-label">Score Accept Mode</label>
                <Select
                  aria-labelledby="score-accept-mode-label"
                  className="field-input"
                  value={formData.score_accept_mode}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      score_accept_mode: e.target.value as ScoreAcceptMode,
                    })
                  }
                >
                  <option value="manual">
                    Manual (admin reviews each score)
                  </option>
                  <option value="auto_accept_seeding">
                    Auto-accept seeding scores only
                  </option>
                  <option value="auto_accept_all">
                    Auto-accept all scores (seeding + bracket)
                  </option>
                </Select>
                {formData.score_accept_mode === 'auto_accept_all' && (
                  <small className="form-hint form-hint--warning">
                    Auto-accepting bracket scores is risky: an incorrect score
                    immediately alters bracket progression.
                  </small>
                )}
              </div>
            </fieldset>

            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={handleCloseModal}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
              >
                {saving
                  ? 'Saving...'
                  : editingEvent
                    ? 'Update Event'
                    : 'Create Event'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {ConfirmDialog}
      {toast.ToastContainer}
    </div>
  );
}
