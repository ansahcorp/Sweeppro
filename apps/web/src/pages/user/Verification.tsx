import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleCheck } from 'lucide-react';
import type { DiditStatusDto } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, PageHeader, Spinner } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';
import { useBranding } from '../../branding';

// Status label/tone come from the shared Didit lifecycle (StateBadge).

export default function Verification() {
  const brand = useBranding();
  const qc = useQueryClient();
  const [consented, setConsented] = useState(false);

  const status = useQuery<DiditStatusDto>({
    queryKey: ['didit-status'],
    queryFn: () => api.get<DiditStatusDto>('/verification/didit/status'),
  });

  const start = useMutation({
    mutationFn: () => api.post<{ sessionId: string; url: string }>('/verification/didit/session', {}),
    onSuccess: (session) => {
      qc.invalidateQueries({ queryKey: ['didit-status'] });
      // Cross-device friendly: same-tab redirect; the callback_method "both"
      // returns the completer to /app/verification/callback when finishing
      // from another device.
      window.location.href = session.url;
    },
  });

  if (status.isLoading) return <Spinner />;
  if (status.isError) {
    return (
      <div>
        <PageHeader title="Identity Verification" subtitle={`Confirm your identity to unlock all ${brand.platformName} features`} />
        <div className="card p-6 text-sm text-muted">Could not load verification status. Please try again.</div>
      </div>
    );
  }

  const data = status.data!;
  const session = data.session;
  const active = session && ['Not Started', 'In Progress', 'Awaiting User', 'Resubmitted'].includes(session.status);

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <PageHeader
        title="Identity Verification"
        subtitle="A one-time government-ID check that keeps your treasury account secure"
        action={
          session ? (
            <StateBadge
              lifecycle="didit"
              state={session.status}
              suffix={session.environment === 'sandbox' ? ' · sandbox' : ''}
            />
          ) : undefined
        }
      />

      {data.verified ? (
        <div className="card space-y-4 p-6">
          <div className="flex items-center gap-3">
            <CircleCheck className="h-8 w-8 text-accent" strokeWidth={1.75} aria-hidden="true" />
            <div>
              <h2 className="font-semibold">Identity verified</h2>
              <p className="text-sm text-muted">Your account is fully unlocked — no further action needed.</p>
            </div>
          </div>
          {data.decision && (
            <dl className="grid grid-cols-1 gap-3 border-t pt-4 text-sm sm:grid-cols-2">
              {data.decision.fullName && <Detail label="Name" value={data.decision.fullName} />}
              {data.decision.dateOfBirth && <Detail label="Date of birth" value={data.decision.dateOfBirth} />}
              {data.decision.documentType && <Detail label="Document" value={data.decision.documentType} />}
              {data.decision.expirationDate && <Detail label="Expires" value={data.decision.expirationDate} />}
              {data.decision.livenessScore != null && <Detail label="Liveness score" value={`${data.decision.livenessScore}/100`} />}
              {data.decision.faceMatchScore != null && <Detail label="Face match score" value={`${data.decision.faceMatchScore}/100`} />}
              {data.decision.amlScore != null && (
                <Detail label="AML screening" value={`${data.decision.amlScore}/100${data.decision.amlTotalHits ? ` · ${data.decision.amlTotalHits} hit(s)` : ' · clear'}`} />
              )}
            </dl>
          )}
        </div>
      ) : (
        <div className="card space-y-5 p-6">
          {session && (
            <div className="flex items-center justify-between rounded-lg border border-gold/40 bg-gold/10 px-4 py-3 text-sm">
              <span>
                You have an unfinished verification session
                {session.completedAt ? '' : ' — you can resume it right where you left off'}.
              </span>
              <StateBadge lifecycle="didit" state={session.status} />
            </div>
          )}

          <div className="space-y-2">
            <h2 className="font-semibold">What to expect</h2>
            <ul className="list-inside list-disc space-y-1 text-sm text-muted">
              <li>Grab a government ID (passport, driver's license, or national ID card).</li>
              <li>Our verification partner, Didit, will photograph the document and take a short selfie video.</li>
              <li>Most verifications finish in under 3 minutes; you'll return here automatically.</li>
            </ul>
          </div>

          <div className="rounded-lg border p-4 text-xs text-muted">
            <p className="mb-2 font-medium text-foreground">Consent &amp; privacy notice</p>
            <p>
              By continuing you consent to {brand.platformName} and its verification partner (Didit) collecting and
              processing your identity-document images, a biometric selfie, and device signals for the sole
              purpose of verifying your identity and screening against sanctions/PEP lists, as required by
              financial regulations. Biometric data is encrypted, used only for this check, and deleted per
              our <a className="text-accent underline" href="/legal/privacy" target="_blank" rel="noreferrer">Privacy Policy</a>.
              Verification is performed over an encrypted connection directly with Didit —
              your document images are never stored on {brand.platformName} servers.
            </p>
          </div>

          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 h-4 w-4 accent-[var(--accent)]"
              checked={consented}
              onChange={e => setConsented(e.target.checked)}
            />
            <span>I have read and accept the biometric data processing notice above.</span>
          </label>

          <div className="flex items-center gap-3">
            <button
              className="btn btn-primary"
              disabled={!consented || start.isPending || !data.configured}
              onClick={() => start.mutate()}
            >
              {start.isPending ? 'Starting…' : active ? 'Resume verification' : 'Start verification'}
              {!start.isPending && <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />}
            </button>
            {!data.configured && (
              <span className="text-xs text-muted">Verification is temporarily unavailable — try again later.</span>
            )}
          </div>

          {start.isError && (
            <p className="text-sm text-bad">
              {(start.error as Error).message || 'Could not start verification — please try again.'}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-wide text-muted">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
