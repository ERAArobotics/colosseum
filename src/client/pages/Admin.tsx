import { useEffect, useCallback, lazy, Suspense } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useEvent } from '../contexts/EventContext';
import Navbar from '../components/Navbar';
import {
  type AdminView,
  isAdminView,
  adminEventPath,
  adminEventsPath,
} from '../utils/routes';
import {
  type Icon,
  BooksIcon,
  CalendarDotsIcon,
  ChartBarIcon,
  ChatsCircleIcon,
  ClipboardTextIcon,
  ClockCounterClockwiseIcon,
  GitForkIcon,
  ListNumbersIcon,
  MedalIcon,
  PlantIcon,
  RankingIcon,
  ScalesIcon,
  ShieldCheckIcon,
  UsersThreeIcon,
} from '../components/icons';
import './Admin.css';
import Select from '../components/ui/Select';

const EventsTab = lazy(() => import('../components/admin/EventsTab'));
const TeamsTab = lazy(() => import('../components/admin/TeamsTab'));
const ScoreSheetsTab = lazy(() => import('../components/admin/ScoreSheetsTab'));
const ScoringTab = lazy(() => import('../components/admin/ScoringTab'));
const SeedingTab = lazy(() => import('../components/admin/SeedingTab'));
const DoubleSeedingTab = lazy(
  () => import('../components/admin/DoubleSeedingTab'),
);
const BracketsTab = lazy(() => import('../components/admin/BracketsTab'));
const QueueTab = lazy(() => import('../components/admin/QueueTab'));
const JudgeChatTab = lazy(() => import('../components/admin/JudgeChatTab'));
const DocumentationTab = lazy(
  () => import('../components/admin/DocumentationTab'),
);
const AwardsTab = lazy(() => import('../components/admin/AwardsTab'));
const OverallTab = lazy(() => import('../components/admin/OverallTab'));
const AdminsTab = lazy(() => import('../components/admin/AdminsTab'));
const AuditTab = lazy(() => import('../components/admin/AuditTab'));

const LOCAL_STORAGE_TAB_KEY = 'colosseum_last_admin_tab';

const TAB_LABELS: Record<AdminView, string> = {
  events: 'Manage Events',
  teams: 'Teams',
  scoresheets: 'Score Sheets',
  scoring: 'Scoring',
  seeding: 'Seeding',
  'double-seeding': 'Double Seeding',
  brackets: 'Brackets',
  queue: 'Queue',
  'judge-chat': 'Judge Chat',
  documentation: 'Documentation',
  awards: 'Awards',
  overall: 'Overall',
  admins: 'Admins',
  audit: 'Audit',
};

const TAB_ICONS: Record<AdminView, Icon> = {
  events: CalendarDotsIcon,
  teams: UsersThreeIcon,
  scoresheets: ClipboardTextIcon,
  scoring: ScalesIcon,
  seeding: ListNumbersIcon,
  'double-seeding': PlantIcon,
  brackets: GitForkIcon,
  queue: ClockCounterClockwiseIcon,
  'judge-chat': ChatsCircleIcon,
  documentation: BooksIcon,
  awards: MedalIcon,
  overall: RankingIcon,
  admins: ShieldCheckIcon,
  audit: ChartBarIcon,
};

const TAB_GROUPS: { label: string; views: AdminView[] }[] = [
  { label: 'Setup', views: ['events', 'teams', 'scoresheets'] },
  {
    label: 'Match day',
    views: [
      'scoring',
      'seeding',
      'double-seeding',
      'brackets',
      'queue',
      'judge-chat',
    ],
  },
  { label: 'Results', views: ['documentation', 'awards', 'overall'] },
  { label: 'System', views: ['admins', 'audit'] },
];

function resolveView(searchView: string | null): AdminView {
  if (isAdminView(searchView)) return searchView;

  const saved = localStorage.getItem(LOCAL_STORAGE_TAB_KEY);
  if (saved === 'templates') return 'scoresheets';
  if (isAdminView(saved)) return saved;

  return 'events';
}

export default function Admin() {
  const { user, loading } = useAuth();
  const {
    selectedEvent,
    events,
    loading: eventsLoading,
    selectEventById,
  } = useEvent();
  const navigate = useNavigate();
  const { eventId: eventIdParam, bracketId: bracketIdParam } = useParams<{
    eventId?: string;
    bracketId?: string;
  }>();
  const [searchParams] = useSearchParams();

  const activeTab: AdminView = bracketIdParam
    ? 'brackets'
    : resolveView(searchParams.get('view'));

  // Sync URL eventId to EventContext once events have loaded
  useEffect(() => {
    if (eventsLoading || events.length === 0) return;

    if (eventIdParam) {
      const id = Number(eventIdParam);
      const exists = events.find((e) => e.id === id);
      if (exists) {
        if (selectedEvent?.id !== id) selectEventById(id);
      } else {
        navigate(adminEventsPath('events'), { replace: true });
      }
    }
  }, [
    eventIdParam,
    events,
    eventsLoading,
    selectedEvent?.id,
    selectEventById,
    navigate,
  ]);

  // Keep localStorage in sync as a fallback for next visit
  useEffect(() => {
    localStorage.setItem(LOCAL_STORAGE_TAB_KEY, activeTab);
  }, [activeTab]);

  const navigateTab = useCallback(
    (view: AdminView) => {
      const eid =
        eventIdParam ?? (selectedEvent ? String(selectedEvent.id) : undefined);
      if (eid) {
        navigate(adminEventPath(eid, view));
      } else {
        navigate(adminEventsPath(view));
      }
    },
    [navigate, eventIdParam, selectedEvent],
  );

  useEffect(() => {
    if (!loading && !user) {
      navigate('/');
    }
  }, [user, loading, navigate]);

  if (loading || eventsLoading) {
    return (
      <div className="app">
        <Navbar />
        <main className="container">
          <p>Loading...</p>
        </main>
      </div>
    );
  }

  if (!user) {
    return null;
  }

  return (
    <div className="app">
      <Navbar />

      <main className="admin-container">
        <div className="admin-layout">
          <aside className="admin-sidebar">
            <label className="sidebar-select">
              <span className="sidebar-group-label">Section</span>
              <Select
                value={activeTab}
                onChange={(e) => navigateTab(e.target.value as AdminView)}
              >
                {TAB_GROUPS.map((group) => (
                  <optgroup key={group.label} label={group.label}>
                    {group.views.map((view) => (
                      <option key={view} value={view}>
                        {TAB_LABELS[view]}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </Select>
            </label>
            <nav className="sidebar-menu" aria-label="Admin sections">
              {TAB_GROUPS.map((group) => (
                <div className="sidebar-group" key={group.label}>
                  <span className="sidebar-group-label">{group.label}</span>
                  {group.views.map((view) => {
                    const TabIcon = TAB_ICONS[view];
                    return (
                      <button
                        key={view}
                        className={`sidebar-item ${activeTab === view ? 'active' : ''}`}
                        onClick={() => navigateTab(view)}
                      >
                        <TabIcon
                          className="sidebar-item-icon"
                          weight="duotone"
                          aria-hidden="true"
                        />
                        {TAB_LABELS[view]}
                      </button>
                    );
                  })}
                </div>
              ))}
            </nav>
          </aside>

          <div className="admin-content">
            <div className="admin-content-header">
              <h2 className="headline with-stop">{TAB_LABELS[activeTab]}</h2>
            </div>

            <Suspense
              fallback={
                <p style={{ color: 'var(--secondary-color)' }}>Loading...</p>
              }
            >
              {activeTab === 'events' && <EventsTab />}
              {activeTab === 'teams' && <TeamsTab />}
              {activeTab === 'scoresheets' && <ScoreSheetsTab />}
              {activeTab === 'scoring' && <ScoringTab />}
              {activeTab === 'seeding' && <SeedingTab />}
              {activeTab === 'double-seeding' && <DoubleSeedingTab />}
              {activeTab === 'brackets' && <BracketsTab />}
              {activeTab === 'queue' && <QueueTab />}
              {activeTab === 'judge-chat' && <JudgeChatTab />}
              {activeTab === 'documentation' && <DocumentationTab />}
              {activeTab === 'awards' && <AwardsTab />}
              {activeTab === 'overall' && <OverallTab />}
              {activeTab === 'admins' && <AdminsTab />}
              {activeTab === 'audit' && (
                <AuditTab onNavigateTab={navigateTab} />
              )}
            </Suspense>
          </div>
        </div>
      </main>
    </div>
  );
}
