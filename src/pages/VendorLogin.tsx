import { Link, useNavigate } from 'react-router-dom';
import { LoginForm } from '../components/LoginForm.tsx';

export default function VendorLogin() {
  const nav = useNavigate();
  return (
    <LoginForm portal="vendor" title="RunPass Vendor" onDone={() => nav('/vendor', { replace: true })}
      footer={(
        <div className="mt-6 border-t divider pt-5">
          <Link to="/volunteer/login" data-testid="vendor-login-as-volunteer" className="btn btn-glass min-h-12 w-full !text-[15px]">
            Login as Volunteer
          </Link>
        </div>
      )} />
  );
}
