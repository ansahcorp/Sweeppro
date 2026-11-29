import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { PartyPopper, TriangleAlert } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { Spinner } from '../../components/ui';

type Phase = 'syncing' | 'done' | 'error';

/**
 * Post-verification landing page. Didit redirects here with
 * ?verificationSessionId={id}&status={status}. The server-side refresh pulls
 * the authoritative decision (dev machines can't receive webhooks); in prod
 * the webhook usually applied the result already and this is a fast no-op.
 */
export default function VerificationCallback() {
  const [searchParams] = useSearchParams();
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>('syncing');
  const [message, setMessage] = useState('Syncing your verification result…');
  const [attempts, setAttempts] = useState(0);
  const ran = useRef(false);

  useEffect(() => {
    if (ran.current) return;
    ran.current = true;

    const sessionId = searchParams.get('verificationSessionId');
    if (!sessionId) {
      setPhase('error');
      setMessage('Missing verification session reference.');
      return;
    }

    let cancelled = false;
    const maxAttempts = 4;

    async function sync(attempt: number): Promise<void> {
      try {
        await api.get(`/verification/didit/callback?refresh=1&verificationSessionId=${encodeURIComponent(sessionId!)}`);
        if (cancelled) return;
        setPhase('done');
        setMessage('Your verification result has been synced.');
        qc.invalidateQueries({ queryKey: ['didit-status'] });
        qc.invalidateQueries({ queryKey: ['me'] });
      } catch {
        if (cancelled) return;
        // The hosted flow may finish a beat behind the redirect — poll briefly.
        if (attempt < maxAttempts) {
          setAttempts(attempt + 1);
          setTimeout(() => void sync(attempt + 1), 2_500);
        } else {
          setPhase('error');
          setMessage('Could not sync the verification result. It may still be processing — check the Verification page in a moment.');
        }
        qc.invalidateQueries({ queryKey: ['didit-status'] });
      }
    }

    void sync(0);
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="card w-full max-w-md space-y-4 p-8 text-center">
        {phase === 'syncing' && (
          <>
            <div className="mx-auto"><Spinner label="" /></div>
            <h1 className="text-lg font-semibold">Verifying…</h1>
            <p className="text-sm text-muted">
              {message}
              {attempts > 0 && ` (retry ${attempts}/${4})`}
            </p>
          </>
        )}
        {phase === 'done' && (
          <>
            <PartyPopper className="h-8 w-8 text-accent" strokeWidth={1.75} aria-hidden="true" />
            <h1 className="text-lg font-semibold">Thank you — verification submitted</h1>
            <p className="text-sm text-muted">{message}</p>
            <Link to="/app/verification" className="btn btn-primary w-full">
              Back to Verification status
            </Link>
          </>
        )}
        {phase === 'error' && (
          <>
            <TriangleAlert className="h-8 w-8 text-yellow-500" strokeWidth={1.75} aria-hidden="true" />
            <h1 className="text-lg font-semibold">Sync pending</h1>
            <p className="text-sm text-muted">{message}</p>
            <Link to="/app/verification" className="btn btn-primary w-full">
              Check verification status
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
