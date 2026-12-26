import { Link } from 'react-router-dom';
import { RunnerShell } from '../components/runner.tsx';

/** A mistyped or old address: say so, and offer the two places people are usually looking for. */
export default function NotFound() {
  return (
    <RunnerShell hero={<h1 className="text-3xl font-extrabold">This page doesn’t exist</h1>}>
      <section className="card p-6">
        <p className="text-lg">The address may be mistyped, or the page has moved.</p>
        <div className="mt-5 grid gap-3">
          <Link to="/register" className="btn btn-brand btn-lg">Register for the run</Link>
          <Link to="/login" className="btn btn-outline btn-lg">Show my race pass</Link>
        </div>
      </section>
    </RunnerShell>
  );
}
