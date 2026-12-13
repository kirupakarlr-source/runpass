import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useParams } from 'react-router-dom';
import Register from './pages/Register.tsx';
import Pass from './pages/Pass.tsx';
import RunnerLogin from './pages/RunnerLogin.tsx';
import RunnerForgot from './pages/RunnerForgot.tsx';
import RunnerHome from './pages/RunnerHome.tsx';
import Poster from './pages/Poster.tsx';
const Admin = lazy(() => import('./pages/Admin.tsx')); // admin + printer/share code stays out of the runner bundle
import AdminPrint from './pages/AdminPrint.tsx';
import VolunteerLogin from './pages/VolunteerLogin.tsx';
import VolunteerHome from './pages/VolunteerHome.tsx';
import VolunteerScan from './pages/VolunteerScan.tsx';
import VendorLogin from './pages/VendorLogin.tsx';
import Vendor from './pages/Vendor.tsx';

export default function App() {
  return (
    <>
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <Suspense fallback={<p className="p-8 text-center" role="status">Loading…</p>}>
        <Routes>
      <Route path="/" element={<Navigate to="/register" replace />} />
      <Route path="/register" element={<Register />} />
      <Route path="/pass/:barcode" element={<Pass />} />
      <Route path="/login" element={<RunnerLogin />} />
      <Route path="/forgot" element={<RunnerForgot />} />
      <Route path="/me" element={<RunnerHome />} />
      <Route path="/admin/poster" element={<Poster />} />
      <Route path="/admin" element={<Admin />} />
      <Route path="/admin/print" element={<AdminPrint />} />
      <Route path="/volunteer/login" element={<VolunteerLogin />} />
      <Route path="/volunteer" element={<VolunteerHome />} />
      <Route path="/volunteer/tshirt" element={<VolunteerScan mode="tshirt" />} />
      <Route path="/volunteer/certificate" element={<VolunteerScan mode="certificate" />} />
      <Route path="/volunteer/scan/:point" element={<ScanPointPage />} />
      <Route path="/vendor/login" element={<VendorLogin />} />
      <Route path="/vendor" element={<Vendor />} />
      {/* old addresses from before the rename */}
      <Route path="/staff/*" element={<StaffRedirect />} />
      <Route path="/staff" element={<Navigate to="/volunteer" replace />} />
      <Route path="*" element={<p className="p-8 text-center">Page not found</p>} />
        </Routes>
      </Suspense>
    </>
  );
}

/** A fresh scan screen for each scan point (its own counter and results). */
function ScanPointPage() {
  const point = useParams().point ?? '';
  return <VolunteerScan key={point} mode={point} />;
}

function StaffRedirect() {
  const rest = useParams()['*'] ?? '';
  return <Navigate to={`/volunteer/${rest}`} replace />;
}
