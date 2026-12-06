import { lazy, Suspense, useState } from 'react';
import {
  Link,
  useLocation,
  useNavigate,
  useSearchParams,
} from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { useEvent } from '../contexts/EventContext';
import {
  getEventStatusClass,
  getEventStatusLabel,
  formatEventDate,
} from '../utils/eventStatus';
import { adminEventPath, adminEventsPath, isAdminView } from '../utils/routes';
import './Navbar.css';
import Select, { type SelectChangeEvent } from './ui/Select';

const Modal = lazy(() => import('./Modal'));

function AdminEventSelector() {
  const { selectedEvent, events, selectEventById } = useEvent();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const handleEventChange = (e: SelectChangeEvent) => {
    const id = e.target.value ? Number(e.target.value) : null;
    selectEventById(id);
    if (id) {
      const raw = searchParams.get('view');
      const view = isAdminView(raw) ? raw : undefined;
      navigate(adminEventPath(id, view));
    } else {
      navigate(adminEventsPath());
    }
  };

  return (
    <div className="nav-event-selector">
      <Select
        className="event-dropdown"
        value={selectedEvent?.id || ''}
        onChange={handleEventChange}
      >
        <option value="">Select an event...</option>
        {events.map((event) => (
          <option key={event.id} value={event.id}>
            {event.name} ({getEventStatusLabel(event.status)})
          </option>
        ))}
      </Select>
      {selectedEvent && (
        <div className="event-details-mini">
          <span
            className={`status-dot ${getEventStatusClass(selectedEvent.status)}`}
          ></span>
          {selectedEvent.event_date && (
            <span className="event-date-mini">
              {formatEventDate(selectedEvent.event_date)}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export default function Navbar() {
  const location = useLocation();
  const { user, logout } = useAuth();
  const [isAboutOpen, setIsAboutOpen] = useState(false);

  const isAdmin = location.pathname.startsWith('/admin');
  const isJudge = location.pathname === '/judge';
  const isHome = location.pathname === '/';
  const isSpectator = location.pathname.startsWith('/spectator');

  const handleLogin = () => {
    window.location.href = '/auth/google';
  };

  const context = isAdmin ? 'Admin' : isJudge ? 'Judge' : null;
  const brand = (
    <>
      <h1 className="brand-wordmark with-stop">Colosseum</h1>
      {context && <span className="brand-context">{context}</span>}
    </>
  );

  return (
    <>
      <nav className="navbar">
        <div className="nav-container">
          <div className="nav-brand">
            {isSpectator ? (
              <span className="brand-link brand-link--spectator">{brand}</span>
            ) : (
              <Link to="/" className="brand-link">
                {brand}
              </Link>
            )}
          </div>

          {isAdmin && <AdminEventSelector />}

          <div className="nav-menu">
            <button
              className="nav-item about-button"
              type="button"
              onClick={() => setIsAboutOpen(true)}
            >
              About
            </button>
            {user ? (
              <>
                <span className="user-info">{user.name}</span>
                <button className="nav-item nav-item--outline" onClick={logout}>
                  Logout
                </button>
              </>
            ) : (
              isHome && (
                <button className="nav-item btn-primary" onClick={handleLogin}>
                  Login with Google
                </button>
              )
            )}
          </div>
        </div>
      </nav>

      {isAboutOpen && (
        <Suspense fallback={null}>
          <Modal
            onClose={() => setIsAboutOpen(false)}
            style={{ maxWidth: isAdmin ? '800px' : '520px' }}
          >
            <h3>About Colosseum</h3>
            <div className="about-content">
              <div>
                <h4>Contributors</h4>
                <ul className="about-list">
                  <li>Tim Corbly</li>
                  <li>Thomas Wells</li>
                </ul>
              </div>
              <div>
                <h4>License</h4>
                <a
                  href="https://www.gnu.org/licenses/agpl-3.0.html"
                  target="_blank"
                  rel="noreferrer"
                >
                  GNU Affero General Public License v3.0
                </a>
              </div>
              <div>
                <h4>Source</h4>
                <a
                  href="https://github.com/kipr/colosseum"
                  target="_blank"
                  rel="noreferrer"
                >
                  github.com/kipr/colosseum
                </a>
              </div>
            </div>
          </Modal>
        </Suspense>
      )}
    </>
  );
}
