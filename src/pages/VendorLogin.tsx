import { Link, useNavigate } from 'react-router-dom';
import { LoginForm } from '../components/LoginForm.tsx';

export default function VendorLogin() {
  const nav = useNavigate();
  return (
    <LoginForm portal="vendor" title="RunPass Vendor" onDone={() => nav('/vendor', { replace: true })}
      footer={<Link to="/volunteer/login" data-testid="vendor-login-as-volunteer" className="btn btn-outline btn-block">Login as Volunteer</Link>} />
  );
}
