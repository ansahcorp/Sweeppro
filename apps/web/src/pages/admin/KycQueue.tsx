import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ArrowRight } from 'lucide-react';
import type { OnboardingCase } from '@sweeppro/shared';
import { api } from '../../api';
import { Badge, Modal, PageHeader, Spinner, StatCard, TablePager, Td, Th, fmtDate, usePagedRows } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';

// Status label/tone come from the shared lifecycle registry (StateBadge).

const TIER_TONE = {
  1: 'green',
  2: 'gold',
  3: 'red',
} as const;

export default function KycQueue() {
  const qc = useQueryClient();
  const { data: cases, isLoading } = useQuery({
    queryKey: ['admin-onboarding-queue'],
    queryFn: () => api.get<OnboardingCase[]>('/admin/onboarding'),
  });

  const [selectedCase, setSelectedCase] = useState<OnboardingCase | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [rejectReason, setRejectReason] = useState('');
  const [filter, setFilter] = useState<'all' | 'edd_review' | 'bank_verification' | 'approved' | 'rejected'>('all');

  const approveMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => api.post(`/admin/onboarding/${id}/approve`, { note }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-onboarding-queue'] });
      setSelectedCase(null);
      setReviewNote('');
    },
  });

  const rejectMutation = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => api.post(`/admin/onboarding/${id}/reject`, { reason }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-onboarding-queue'] });
      setSelectedCase(null);
      setRejectReason('');
    },
  });

  const requestInfoMutation = useMutation({
    mutationFn: ({ id, note }: { id: string; note: string }) => api.post(`/admin/onboarding/${id}/request-info`, { note }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-onboarding-queue'] });
      setSelectedCase(null);
      setReviewNote('');
    },
  });

  const filteredCases = (cases ?? []).filter(c => (filter === 'all' ? true : c.status === filter));
  const queue = usePagedRows(filteredCases, [filter, filteredCases.length]);

  if (isLoading || !cases) return <Spinner label="Loading compliance onboarding queue…" />;
  const eddCount = cases.filter(c => c.status === 'edd_review').length;
  const approvedCount = cases.filter(c => c.status === 'approved').length;
  const pendingBankCount = cases.filter(c => c.status === 'bank_verification').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Onboarding & KYC/AML Queue"
        subtitle="Review identity dossiers, Ultimate Beneficial Ownership (UBO), automated checks, and approve Enhanced Due Diligence (EDD) files."
      />

      <div className="grid gap-4 sm:grid-cols-4">
        <StatCard label="In EDD Review" value={String(eddCount)} sub="Requires compliance sign-off" icon="🔍" />
        <StatCard label="Pending Bank Verification" value={String(pendingBankCount)} sub="Awaiting fund source check" icon="⏱" />
        <StatCard label="Approved & Active" value={String(approvedCount)} icon="✓" />
        <StatCard label="Total Applications" value={String(cases.length)} icon="☰" />
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {[
          { key: 'all', label: `All Files (${cases.length})` },
          { key: 'edd_review', label: `EDD Queue (${eddCount})` },
          { key: 'bank_verification', label: `Bank Verification (${pendingBankCount})` },
          { key: 'approved', label: `Approved (${approvedCount})` },
          { key: 'rejected', label: `Rejected (${cases.filter(c => c.status === 'rejected').length})` },
        ].map(t => (
          <button
            key={t.key}
            onClick={() => setFilter(t.key as any)}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition ${
              filter === t.key ? 'bg-accent text-white' : 'border border-border bg-surface text-muted hover:text-text'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-raised">
              <tr>
                <Th>Applicant / Entity</Th>
                <Th>Type & Jurisdiction</Th>
                <Th>Risk Tier</Th>
                <Th>Status</Th>
                <Th>Bank Match</Th>
                <Th>Submitted</Th>
                <Th>Actions</Th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {queue.pageRows.map(c => (
                <tr key={c.id} className="hover:bg-raised/50">
                  <Td className="font-semibold">
                    <div>{c.personal?.fullLegalName || c.corporate?.legalName || c.user?.name}</div>
                    <div className="text-xs text-muted">{c.user?.email}</div>
                  </Td>
                  <Td>
                    <span className="capitalize">{c.entityType ?? 'Individual'}</span>
                    <span className="block text-xs text-muted">{c.country ?? '—'}</span>
                  </Td>
                  <Td>
                    {c.riskTier ? (
                      <Badge tone={TIER_TONE[c.riskTier]}>Tier {c.riskTier} (Score {c.riskScore ?? 0})</Badge>
                    ) : (
                      <span className="text-xs text-muted">Unscored</span>
                    )}
                  </Td>
                  <Td>
                    <StateBadge lifecycle="onboarding" state={c.status} />
                  </Td>
                  <Td>
                    <span className={`inline-flex items-center gap-1 ${c.bankVerified ? 'text-accent font-semibold' : 'text-muted'}`}>
                      {c.bankVerified && <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" />}{c.bankVerified ? 'Verified' : 'Pending'}
                    </span>
                  </Td>
                  <Td className="text-muted">{c.submittedAt ? fmtDate(c.submittedAt) : 'Draft'}</Td>
                  <Td>
                    <button
                      className="text-xs font-bold text-accent hover:underline"
                      onClick={() => {
                        setSelectedCase(c);
                        setReviewNote(c.reviewNotes ?? '');
                      }}
                    >
                      <span className="inline-flex items-center gap-0.5">Review File <ArrowRight className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden="true" /></span>
                    </button>
                  </Td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <TablePager page={queue.page} pageCount={queue.pageCount} total={queue.total} setPage={queue.setPage} label="applications" />
      </div>

      {/* Case Review Modal */}
      <Modal open={!!selectedCase} onClose={() => setSelectedCase(null)} title={selectedCase ? `Compliance Review: ${selectedCase.user?.name}` : ''}>
        {selectedCase && (
          <div className="space-y-5 text-xs max-h-[75vh] overflow-y-auto pr-1">
            {/* Header badges */}
            <div className="flex flex-wrap items-center gap-2">
              <StateBadge lifecycle="onboarding" state={selectedCase.status} prefix="Status: " />
              {selectedCase.riskTier && (
                <Badge tone={TIER_TONE[selectedCase.riskTier]}>
                  Risk Tier {selectedCase.riskTier} (Score {selectedCase.riskScore})
                </Badge>
              )}
              <Badge tone={selectedCase.requiresEdd ? 'gold' : 'gray'}>
                {selectedCase.requiresEdd ? 'Enhanced Due Diligence' : 'Standard Due Diligence'}
              </Badge>
            </div>

            {/* Applicant Summary */}
            <div className="rounded-[10px] border border-border bg-raised/50 p-3 space-y-2">
              <div className="font-bold text-sm">Entity & Identity Dossier</div>
              <div className="grid grid-cols-2 gap-2 text-muted">
                <div>Email: <span className="text-text font-medium">{selectedCase.user?.email}</span></div>
                <div>Organization: <span className="text-text font-medium">{selectedCase.user?.organization}</span></div>
                <div>Entity Type: <span className="text-text font-medium capitalize">{selectedCase.entityType ?? 'individual'}</span></div>
                <div>Country: <span className="text-text font-medium">{selectedCase.country ?? '—'}</span></div>
              </div>

              {selectedCase.personal && (
                <div className="pt-2 border-t border-border space-y-1">
                  <div>Full Legal Name: <span className="text-text font-medium">{selectedCase.personal.fullLegalName}</span></div>
                  <div>DOB / Nationality: <span className="text-text font-medium">{selectedCase.personal.dateOfBirth} ({selectedCase.personal.nationality})</span></div>
                  <div>Tax ID / Doc ID: <span className="text-text font-medium">{selectedCase.personal.taxId} / {selectedCase.personal.idNumber}</span></div>
                  <div>Residential Address: <span className="text-text font-medium">{selectedCase.personal.residentialAddress}</span></div>
                  <div>Source of Funds: <span className="text-text font-medium">{selectedCase.personal.sourceOfFunds}</span></div>
                  <div>PEP Status: <span className={selectedCase.personal.isPep ? 'text-red-500 font-bold' : 'text-text font-medium'}>{selectedCase.personal.isPep ? 'PEP Positive' : 'No'}</span></div>
                </div>
              )}

              {selectedCase.corporate && (
                <div className="pt-2 border-t border-border space-y-1">
                  <div>Legal Entity: <span className="text-text font-medium">{selectedCase.corporate.legalName} ({selectedCase.corporate.registrationNumber})</span></div>
                  <div>Industry: <span className="text-text font-medium">{selectedCase.corporate.industry} (Est. {selectedCase.corporate.foundedYear})</span></div>
                  <div>Registered Address: <span className="text-text font-medium">{selectedCase.corporate.registeredAddress}</span></div>
                  <div>Structure: <span className="text-text font-medium">{selectedCase.corporate.corporateStructure}</span></div>
                  <div>Monthly Target Volume: <span className="text-text font-medium">{selectedCase.corporate.expectedMonthlyVolume.toLocaleString()} USD</span></div>
                  <div>Authorized Signatories: <span className="text-text font-medium">{selectedCase.corporate.authorizedSignatories}</span></div>

                  <div className="pt-2">
                    <div className="font-semibold text-text">Beneficial Owners (25%+ UBO):</div>
                    {selectedCase.corporate.beneficialOwners.map((b, idx) => (
                      <div key={idx} className="rounded bg-surface p-2 mt-1 flex justify-between items-center">
                        <span>{b.name} ({b.ownershipPct}%) · {b.nationality}</span>
                        {b.isPep && <Badge tone="red">PEP</Badge>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Document Vault */}
            <div className="rounded-[10px] border border-border p-3 space-y-2">
              <div className="font-bold text-sm">Document Vault & Cryptographic Hashes</div>
              {selectedCase.documents.length === 0 ? (
                <div className="text-muted">No documents uploaded.</div>
              ) : (
                <div className="space-y-1.5">
                  {selectedCase.documents.map(d => (
                    <div key={d.id} className="flex justify-between items-center bg-raised/70 rounded p-2">
                      <div>
                        <div className="font-medium text-text">{d.name} <span className="text-muted">({d.category})</span></div>
                        <div className="font-mono text-[10px] text-muted truncate max-w-xs">SHA-256: {d.sha256}</div>
                      </div>
                      <Badge tone={d.status === 'verified' ? 'green' : 'gold'}>{d.status}</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Verification Checks */}
            <div className="rounded-[10px] border border-border p-3 space-y-2">
              <div className="font-bold text-sm">Automated Regulatory Checks</div>
              <div className="space-y-1">
                {selectedCase.checks.map(c => (
                  <div key={c.id} className="flex justify-between items-center bg-raised/40 rounded p-2">
                    <div>
                      <div className="font-semibold text-text">{c.label}</div>
                      <div className="text-muted">{c.detail}</div>
                    </div>
                    <Badge tone={c.status === 'passed' ? 'green' : c.status === 'flagged' ? 'gold' : 'red'}>{c.status}</Badge>
                  </div>
                ))}
              </div>
            </div>

            {/* Compliance Decision Actions */}
            <div className="space-y-3 pt-2 border-t border-border">
              <div>
                <label className="label">Compliance Review Notes / Decision Rationale</label>
                <textarea
                  className="input min-h-20 text-xs font-mono"
                  placeholder="Record rationale for EDD approval, request for information, or risk mitigation…"
                  value={reviewNote}
                  onChange={e => setReviewNote(e.target.value)}
                />
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <button
                  className="btn-ghost text-red-500 hover:bg-red-500/10"
                  disabled={rejectMutation.isPending}
                  onClick={() => rejectMutation.mutate({ id: selectedCase.id, reason: reviewNote || 'Application rejected by compliance review.' })}
                >
                  Reject Application
                </button>
                <button
                  className="btn-ghost"
                  disabled={requestInfoMutation.isPending}
                  onClick={() => requestInfoMutation.mutate({ id: selectedCase.id, note: reviewNote || 'Additional KYC/KYB information requested.' })}
                >
                  Request Info from User
                </button>
                <button
                  className="btn-primary"
                  disabled={approveMutation.isPending}
                  onClick={() => approveMutation.mutate({ id: selectedCase.id, note: reviewNote || 'Compliance approval granted.' })}
                >
                  {approveMutation.isPending
                    ? 'Approving…'
                    : selectedCase.bankVerified
                    ? 'Approve & Activate Account'
                    : 'Approve EDD (Proceed to Bank Check)'}
                </button>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
