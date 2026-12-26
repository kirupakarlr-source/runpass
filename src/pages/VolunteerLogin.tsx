import { Link, useNavigate } from 'react-router-dom';
import { LoginForm } from '../components/LoginForm.tsx';
import { InstallApp } from './VolunteerHome.tsx';

export default function VolunteerLogin() {
  const nav = useNavigate();
  return (
    <LoginForm portal="volunteer" title="RunPass Volunteer" onDone={() => nav('/volunteer', { replace: true })}
      footer={(
        <div className="text-center">
          <p className="text-base text-ink-2">Are you a participant?</p>
          <div className="mt-2 grid gap-3">
            <Link to="/login" data-testid="login-as-runner" className="btn btn-outline">Login as Participant</Link>
            <Link to="/vendor/login" data-testid="login-as-vendor" className="btn btn-outline">Login as Vendor</Link>
            <InstallApp />
          </div>
        </div>
      )} />
  );
}
