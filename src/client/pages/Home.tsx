import { useEffect } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import Navbar from '../components/Navbar';
import Arc, { Kicker } from '../components/Arc';
import { BinocularsIcon } from '../components/icons';
import './Home.css';

export default function Home() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { user, loading } = useAuth();

  // Handle redirect after OAuth login
  useEffect(() => {
    if (searchParams.get('logged_in') === '1' && !loading) {
      // Clear the query param from URL
      window.history.replaceState({}, '', '/');

      if (user) {
        // User is logged in, redirect to admin
        navigate('/admin/events', { replace: true });
      }
    }
  }, [searchParams, user, loading, navigate]);

  return (
    <div className="app">
      <Navbar />
      <main className="home">
        <section className="hero on-navy texture-dots">
          <Arc className="hero-arc" />
          <div className="hero-inner">
            <Kicker>Tournament scoring</Kicker>
            <h2 className="headline with-stop">Welcome to Colosseum</h2>
            <p>
              Score sheets, seeding, brackets and live results for robotics
              tournaments.
            </p>
          </div>
        </section>

        <div className="role-selection">
          <Link to="/judge" className="role-card role-card-clickable">
            <div className="role-icon">
              <img src="/images/botguy-red-trans-small.png" alt="" />
            </div>
            <span className="role-kicker">At the table</span>
            <h3>Judge / Scorer</h3>
            <p>Open a score sheet with your access code and score a run.</p>
            <ul className="role-features">
              <li>Digital score sheets with live totals</li>
              <li>Teams are called up from the queue</li>
              <li>Scores go straight to the tournament</li>
            </ul>
            <span className="role-cta">Open score sheets</span>
          </Link>

          {/* Logged-out admins go through the server's OAuth route, so that
              link needs a full page load rather than client-side routing. */}
          <Link
            to={user ? '/admin/events' : '/auth/google'}
            reloadDocument={!user}
            className="role-card role-card-clickable"
          >
            <div className="role-icon">
              <img src="/images/KIPR-Logo-bk-tiny.jpg" alt="" />
            </div>
            <span className="role-kicker">Behind the desk</span>
            <h3>Administrator</h3>
            <p>Set up events and run the tournament from check-in to awards.</p>
            <ul className="role-features">
              <li>Events, teams and score sheet templates</li>
              <li>Review and accept submitted scores</li>
              <li>Seeding, brackets and the game queue</li>
            </ul>
            <span className="role-cta">
              {user ? 'Open admin' : 'Sign in with Google'}
            </span>
          </Link>

          <Link to="/spectator" className="role-card role-card-clickable">
            <div className="role-icon role-icon-glyph">
              <BinocularsIcon weight="duotone" aria-hidden="true" />
            </div>
            <span className="role-kicker">In the stands</span>
            <h3>Spectator</h3>
            <p>Follow seeding scores, rankings and brackets as they happen.</p>
            <ul className="role-features">
              <li>Seeding scores and rankings</li>
              <li>Bracket progress, game by game</li>
              <li>No login required</li>
            </ul>
            <span className="role-cta">View events</span>
          </Link>
        </div>
      </main>
    </div>
  );
}
