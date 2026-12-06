import { useState } from 'react';
import {
  Button,
  Calendar,
  CalendarCell,
  CalendarGrid,
  DateInput,
  DatePicker as AriaDatePicker,
  DateSegment,
  Dialog,
  Group,
  Heading,
  Popover,
} from 'react-aria-components';
import { parseDate } from '@internationalized/date';
import { CalendarBlankIcon, CaretLeftIcon, CaretRightIcon } from '../icons';
import './ui.css';

export interface DatePickerProps {
  /** `YYYY-MM-DD`, or an empty string for no date. */
  value: string;
  onChange: (value: string) => void;
  id?: string;
  disabled?: boolean;
  required?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

function toCalendarDate(value: string) {
  try {
    return value ? parseDate(value) : null;
  } catch {
    return null;
  }
}

export default function DatePicker({
  value,
  onChange,
  id,
  disabled,
  required,
  'aria-label': ariaLabel,
  'aria-labelledby': ariaLabelledBy,
}: DatePickerProps) {
  // Popovers must render inside an open <dialog>, or its top layer hides them.
  const [portalContainer, setPortalContainer] = useState<Element | undefined>();

  return (
    <AriaDatePicker
      className="ui-date"
      value={toCalendarDate(value)}
      onChange={(date) => onChange(date ? date.toString() : '')}
      isDisabled={disabled}
      isRequired={required}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
    >
      <Group
        id={id}
        className="ui-date-group"
        ref={(el: HTMLDivElement | null) => {
          const dialog = el?.closest('dialog') ?? undefined;
          setPortalContainer((prev) => (prev === dialog ? prev : dialog));
        }}
      >
        <DateInput className="ui-date-input">
          {(segment) => (
            <DateSegment segment={segment} className="ui-date-segment" />
          )}
        </DateInput>
        <Button className="ui-date-button" aria-label="Open calendar">
          <CalendarBlankIcon weight="duotone" size={18} aria-hidden />
        </Button>
      </Group>
      <Popover
        className="ui-popover ui-date-popover"
        UNSTABLE_portalContainer={portalContainer}
        offset={4}
      >
        <Dialog className="ui-date-dialog">
          <Calendar className="ui-calendar">
            <header className="ui-calendar-header">
              <Button slot="previous" className="ui-calendar-nav">
                <CaretLeftIcon weight="bold" size={14} aria-hidden />
              </Button>
              <Heading className="ui-calendar-title" />
              <Button slot="next" className="ui-calendar-nav">
                <CaretRightIcon weight="bold" size={14} aria-hidden />
              </Button>
            </header>
            <CalendarGrid className="ui-calendar-grid">
              {(date) => (
                <CalendarCell date={date} className="ui-calendar-cell" />
              )}
            </CalendarGrid>
          </Calendar>
        </Dialog>
      </Popover>
    </AriaDatePicker>
  );
}
