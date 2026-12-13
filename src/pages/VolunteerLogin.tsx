import { Link, useNavigate } from 'react-router-dom';
import { LoginForm } from '../components/LoginForm.tsx';
import { InstallApp } from './VolunteerHome.tsx';

export default function VolunteerLogin() {
  const nav = useNavigate();
  return (
    <>
      <LoginForm portal="volunteer" title="RunPass Volunteer" onDone={() => nav('/volunteer', { replace: true })}
        footer={(
          <div className="mt-6 border-t divider pt-5">
            <p className="text-center text-sm text-slate-500">Are you a participant?</p>
            <Link to="/login" data-testid="login-as-runner"
              className="btn btn-glass mt-3 min-h-12 w-full !text-[15px]">
              <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="13" cy="4" r="1.6" fill="currentColor" stroke="none" />
                <path d="M13 8.5 10.6 12l2.2 3.2.5 5M10.6 12l-2.6 3.4.7 4.6M12.8 15.2l2.6 1.6 1.8 3.2M11 9.8l3.9 1.2 2.4 2" />
              </svg>
              Login as Participant
              <span aria-hidden>→</span>
            </Link>
            <p className="mt-2.5 text-center text-xs text-slate-500">View your barcode, bib number and certificate</p>
            <Link to="/vendor/login" data-testid="login-as-vendor"
              className="btn btn-glass mt-3 min-h-12 w-full !text-[15px]">
              Login as Vendor
              <span aria-hidden>→</span>
            </Link>
          </div>
        )} />
      <div className="fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] flex justify-center"><InstallApp /></div>
    </>
  );
}
