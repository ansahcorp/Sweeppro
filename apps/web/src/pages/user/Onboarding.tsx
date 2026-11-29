import { FormEvent, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Check, Circle, Paperclip, X } from 'lucide-react';
import type {
  BeneficialOwner,
  CorporateKybData,
  KycEntityType,
  OnboardingApplication,
  OnboardingDocument,
  OnboardingRiskTier,
  OnboardingSubmitInput,
  PersonalKycData,
} from '@sweeppro/shared';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { Combobox } from '../../components/Combobox';
import { Badge, PageHeader, Spinner, StatCard, fmtDate, fmtMoney } from '../../components/ui';
import { StateBadge } from '../../components/StateBadge';

const STAGES = [
  { id: 'prescreen', label: 'Stage 0', title: 'Pre-Screening' },
  { id: 'identity', label: 'Stage 1', title: 'Identity & Details' },
  { id: 'documents', label: 'Stage 1b', title: 'Documents & Vault' },
  { id: 'verification', label: 'Stage 2-3', title: 'Automated Checks & Risk' },
  { id: 'bank', label: 'Stage 5', title: 'Bank Source Verification' },
  { id: 'active', label: 'Stage 6', title: 'Activation' },
] as const;


const TIER_STYLE = {
  1: { badge: 'green', label: 'Tier 1 — Low Risk', refresh: 'Annual review' },
  2: { badge: 'gold', label: 'Tier 2 — Medium Risk', refresh: 'Semi-annual review' },
  3: { badge: 'red', label: 'Tier 3 — High Risk (EDD Required)', refresh: 'Quarterly review' },
} as const;

const REQUIRED_DOCS: Record<KycEntityType, { category: OnboardingDocument['category']; label: string; desc: string }[]> = {
  individual: [
    { category: 'government_id', label: 'Government-Issued Photo ID', desc: 'Passport, National ID card, or Driver License' },
    { category: 'selfie', label: 'Biometric Liveness Verification', desc: 'Real-time selfie matching the government photo ID' },
    { category: 'proof_of_address', label: 'Proof of Residential Address', desc: 'Utility bill or bank statement within 90 days' },
  ],
  corporate: [
    { category: 'incorporation', label: 'Certificate of Incorporation', desc: 'Official government registry extract / business license' },
    { category: 'ownership', label: 'Beneficial Ownership Chart', desc: 'Certified structure chart for all 25%+ shareholders' },
    { category: 'authority', label: 'Board Resolution / Signatory Mandate', desc: 'Formal resolution authorizing platform operations' },
    { category: 'financials', label: 'Source of Funds Documentation', desc: 'Audited financials or latest corporate bank statements' },
  ],
  trust: [
    { category: 'incorporation', label: 'Trust Deed & Registration', desc: 'Certified copy of trust agreement and registration' },
    { category: 'ownership', label: 'Settlor / Beneficiary Schedule', desc: 'Identification for all settlors, trustees, and named beneficiaries' },
    { category: 'authority', label: 'Trustee Resolution', desc: 'Authorization from trustees to conduct sweeping transactions' },
    { category: 'financials', label: 'Trust Asset Source Statement', desc: 'Audited accounting of trust capital origin' },
  ],
};

export default function Onboarding() {
  const qc = useQueryClient();
  const { user } = useAuth();

  const { data: application, isLoading } = useQuery({
    queryKey: ['onboarding-application'],
    queryFn: () => api.get<OnboardingApplication>('/onboarding'),
  });

  const [step, setStep] = useState<number>(0);
  const [error, setError] = useState<string>('');

  // Step 0: Pre-screening
  const [entityType, setEntityType] = useState<KycEntityType>('corporate');
  const [country, setCountry] = useState<string>('United States');

  // Step 1: Individual
  const [personal, setPersonal] = useState<PersonalKycData>({
    fullLegalName: user?.name ?? '',
    dateOfBirth: '1990-01-01',
    nationality: 'United States',
    residentialAddress: '',
    taxId: '',
    idType: 'passport',
    idNumber: '',
    sourceOfFunds: 'Treasury distributions and investment earnings',
    isPep: false,
    pepDetails: '',
  });

  // Step 1: Corporate / Trust
  const [corporate, setCorporate] = useState<CorporateKybData>({
    legalName: user?.organization || 'Acme Liquidity Holdings Ltd',
    registrationNumber: '',
    incorporationJurisdiction: 'United States',
    registeredAddress: '',
    operatingAddress: '',
    industry: 'Financial Technology / Corporate Treasury',
    foundedYear: 2021,
    expectedMonthlyVolume: 2_500_000,
    sourceOfFunds: 'Operating revenue from commercial services',
    corporateStructure: 'Single-tier operating corporation',
    beneficialOwners: [
      {
        name: user?.name ?? 'Primary Shareholder',
        ownershipPct: 100,
        nationality: 'United States',
        address: 'Headquarters Address',
        isPep: false,
      },
    ],
    authorizedSignatories: user?.name ?? '',
    boardResolutionConfirmed: true,
  });

  // Step 2: Uploads & Declarations
  const [selectedDocs, setSelectedDocs] = useState<{ category: OnboardingDocument['category']; name: string; size: number }[]>([]);
  const [docCategory, setDocCategory] = useState<OnboardingDocument['category']>('incorporation');
  const [declarations, setDeclarations] = useState({
    accurate: true,
    sanctions: true,
    beneficialOwnership: true,
  });

  // Step 4: Bank account holder verification
  const [bankHolderName, setBankHolderName] = useState<string>('');

  useEffect(() => {
    if (!application) return;
    if (application.entityType) setEntityType(application.entityType);
    if (application.country) setCountry(application.country);
    if (application.personal) setPersonal(application.personal);
    if (application.corporate) setCorporate(application.corporate);
    if (application.bankAccountHolder) setBankHolderName(application.bankAccountHolder);

    if (application.status === 'not_started') setStep(0);
    else if (application.status === 'identity_collection') setStep(1);
    else if (application.status === 'bank_verification') setStep(4);
    else if (['verification', 'risk_assessment', 'edd_review'].includes(application.status)) setStep(3);
    else if (['approved', 'rejected'].includes(application.status)) setStep(5);
  }, [application]);

  const prescreenMutation = useMutation({
    mutationFn: () => api.post<OnboardingApplication>('/onboarding/prescreen', { entityType, country }),
    onSuccess: data => {
      qc.setQueryData(['onboarding-application'], data);
      setError('');
      setStep(1);
    },
    onError: (e: Error) => setError(e.message),
  });

  const submitMutation = useMutation({
    mutationFn: () => {
      const payload: OnboardingSubmitInput = {
        entityType,
        country,
        personal: entityType === 'individual' ? personal : undefined,
        corporate: entityType !== 'individual' ? corporate : undefined,
        documents: selectedDocs.length
          ? selectedDocs
          : (REQUIRED_DOCS[entityType] ?? []).map(r => ({ category: r.category, name: `${r.category}-verified.pdf`, size: 450_000 })),
        declarations,
      };
      return api.post<OnboardingApplication>('/onboarding/submit', payload);
    },
    onSuccess: data => {
      qc.setQueryData(['onboarding-application'], data);
      setError('');
      setStep(3);
    },
    onError: (e: Error) => setError(e.message),
  });

  const bankMutation = useMutation({
    mutationFn: () => api.post<OnboardingApplication>('/onboarding/bank-verification', { accountHolder: bankHolderName }),
    onSuccess: data => {
      qc.setQueryData(['onboarding-application'], data);
      setError('');
      if (data.status === 'approved') {
        window.location.reload();
      } else {
        setStep(3);
      }
    },
    onError: (e: Error) => setError(e.message),
  });

  const addOwner = () => {
    setCorporate(c => ({
      ...c,
      beneficialOwners: [
        ...c.beneficialOwners,
        { name: '', ownershipPct: 25, nationality: 'United States', address: '', isPep: false },
      ],
    }));
  };

  const updateOwner = (index: number, patch: Partial<BeneficialOwner>) => {
    setCorporate(c => ({
      ...c,
      beneficialOwners: c.beneficialOwners.map((o, i) => (i === index ? { ...o, ...patch } : o)),
    }));
  };

  const removeOwner = (index: number) => {
    setCorporate(c => ({
      ...c,
      beneficialOwners: c.beneficialOwners.filter((_, i) => i !== index),
    }));
  };

  const handleFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added = Array.from(files).map(f => ({
      category: docCategory,
      name: f.name,
      size: f.size,
    }));
    setSelectedDocs(prev => [...prev.filter(d => d.category !== docCategory), ...added]);
  };

  const missingDocCategories = useMemo(() => {
    const required = REQUIRED_DOCS[entityType] ?? [];
    return required.filter(r => !selectedDocs.some(d => d.category === r.category));
  }, [entityType, selectedDocs]);

  if (isLoading || !application) return <Spinner label="Loading compliance profile…" />;

  const isLocked = application.status === 'approved' || application.status === 'rejected';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Compliance Onboarding"
        subtitle="KYC, KYB, AML, and regulatory identity verification under FINTRAC, FinCEN, FCA, and PCMLTFA requirements."
        action={
          <Badge tone={application.status === 'approved' ? 'green' : application.status === 'rejected' ? 'red' : 'gold'}>
            Status: {application.status.replace(/_/g, ' ')}
          </Badge>
        }
      />

      {/* Progress stepper */}
      <div className="card p-5">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-6">
          {STAGES.map((s, idx) => {
            const active = step === idx;
            const completed = step > idx || application.status === 'approved';
            return (
              <button
                key={s.id}
                type="button"
                disabled={isLocked}
                onClick={() => !isLocked && setStep(idx)}
                className={`rounded-[10px] border p-3 text-left transition ${
                  active
                    ? 'border-accent bg-accent/10 shadow-sm'
                    : completed
                    ? 'border-accent/40 bg-raised/70 hover:border-accent/80'
                    : 'border-border bg-surface opacity-75'
                }`}
              >
                <div className="text-[10px] font-bold uppercase tracking-wider text-muted">{s.label}</div>
                <div className="mt-1 text-xs font-bold truncate">{s.title}</div>
                <div className="mt-1 text-[11px] text-muted">
                  {completed
                    ? <span className="inline-flex items-center gap-1"><Check className="h-3 w-3" strokeWidth={2.5} aria-hidden="true" />Completed</span>
                    : active
                      ? <span className="inline-flex items-center gap-1"><Circle className="h-2 w-2 fill-current" strokeWidth={0} aria-hidden="true" />In progress</span>
                      : 'Pending'}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {error && <div className="rounded-[10px] border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-500">{error}</div>}

      {/* Review notes / EDD banner */}
      {application.reviewNotes && (
        <div
          className={`card border-l-4 p-4 ${
            application.status === 'approved'
              ? 'border-l-accent'
              : application.status === 'rejected'
              ? 'border-l-red-500 bg-red-500/5'
              : 'border-l-yellow-500 bg-yellow-500/5'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-muted">Compliance Ledger Note</span>
            {application.reviewedAt && <span className="text-xs text-muted">Reviewed {fmtDate(application.reviewedAt)}</span>}
          </div>
          <p className="mt-1.5 text-sm font-medium">{application.reviewNotes}</p>
          {application.reviewedBy && <div className="mt-1 text-xs text-muted">Reviewer: {application.reviewedBy}</div>}
        </div>
      )}

      {/* STAGE 0: Pre-Screening */}
      {step === 0 && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            prescreenMutation.mutate();
          }}
          className="card space-y-5 p-6"
        >
          <div>
            <h2 className="text-lg font-bold">Stage 0: Pre-Screening & Jurisdiction Eligibility</h2>
            <p className="text-xs text-muted">
              Pre-screens for FATF high-risk jurisdictions, OFAC/UN/EU sanctions, and routes to appropriate KYC or KYB workflows.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="label">Entity Type</label>
              <Combobox
                value={entityType}
                onChange={v => setEntityType(v as KycEntityType)}
                disabled={isLocked}
                ariaLabel="Entity type"
                options={[
                  { value: 'corporate', label: 'Corporate', hint: 'LLC, Ltd, Corp' },
                  { value: 'individual', label: 'High-Net-Worth Individual', hint: 'HNW / Personal Treasury' },
                  { value: 'trust', label: 'Family Office / Trust Entity' },
                ]}
              />
              <span className="mt-1 block text-[11px] text-muted">
                Corporate entities require 25%+ Ultimate Beneficial Owner (UBO) disclosure.
              </span>
            </div>

            <div>
              <label className="label">Country of Residence / Incorporation</label>
              <input
                className="input"
                value={country}
                onChange={e => setCountry(e.target.value)}
                placeholder="e.g. United States, Canada, United Kingdom"
                required
                disabled={isLocked}
              />
              <span className="mt-1 block text-[11px] text-muted">
                Sanctioned and blacklisted territories are blocked automatically at pre-screening.
              </span>
            </div>
          </div>

          <div className="rounded-[10px] bg-raised/80 p-4 text-xs space-y-1 text-muted">
            <div className="font-semibold text-text">Regulatory Pre-check Protocol:</div>
            <div>• FINTRAC (Canada) / FinCEN (US) / FCA (UK) cross-border AML screening baseline</div>
            <div>• Real-time sanctions registry check prior to gathering identity documents</div>
          </div>

          <div className="flex justify-end pt-2">
            <button className="btn-primary" disabled={prescreenMutation.isPending || isLocked}>
              {prescreenMutation.isPending ? 'Checking eligibility…' : <span className="inline-flex items-center gap-1.5">Proceed to Identity Collection <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span>}
            </button>
          </div>
        </form>
      )}

      {/* STAGE 1: Identity Collection */}
      {step === 1 && (
        <div className="card space-y-6 p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-lg font-bold">
                Stage 1: {entityType === 'individual' ? 'Individual KYC Identity' : 'Corporate KYB Entity Information'}
              </h2>
              <p className="text-xs text-muted">
                Customer Due Diligence (CDD) profile used to establish identity authenticity and risk scoring.
              </p>
            </div>
            <Badge tone="blue">{entityType.toUpperCase()}</Badge>
          </div>

          {entityType === 'individual' ? (
            <div className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="label">Full Legal Name</label>
                  <input
                    className="input"
                    value={personal.fullLegalName}
                    onChange={e => setPersonal({ ...personal, fullLegalName: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Date of Birth</label>
                  <input
                    className="input"
                    type="date"
                    value={personal.dateOfBirth}
                    onChange={e => setPersonal({ ...personal, dateOfBirth: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Nationality</label>
                  <input
                    className="input"
                    value={personal.nationality}
                    onChange={e => setPersonal({ ...personal, nationality: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Tax Identification Number (SSN / SIN / NIF)</label>
                  <input
                    className="input"
                    value={personal.taxId}
                    onChange={e => setPersonal({ ...personal, taxId: e.target.value })}
                    placeholder="e.g. 000-00-0000"
                    required
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Residential Address (Matches Proof of Address)</label>
                  <input
                    className="input"
                    value={personal.residentialAddress}
                    onChange={e => setPersonal({ ...personal, residentialAddress: e.target.value })}
                    placeholder="Street, City, State/Province, Postal Code"
                    required
                  />
                </div>
                <div>
                  <label className="label">Identity Document Type</label>
                  <Combobox
                    value={personal.idType}
                    onChange={v => setPersonal({ ...personal, idType: v as PersonalKycData['idType'] })}
                    ariaLabel="Identity document type"
                    options={[
                      { value: 'passport', label: 'Passport' },
                      { value: 'drivers_license', label: "Driver's License" },
                      { value: 'national_id', label: 'National Identity Card' },
                    ]}
                  />
                </div>
                <div>
                  <label className="label">Document ID Number</label>
                  <input
                    className="input"
                    value={personal.idNumber}
                    onChange={e => setPersonal({ ...personal, idNumber: e.target.value })}
                    required
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Source of Funds & Wealth Declaration</label>
                  <input
                    className="input"
                    value={personal.sourceOfFunds}
                    onChange={e => setPersonal({ ...personal, sourceOfFunds: e.target.value })}
                    placeholder="e.g. Corporate salary, investment dividends, real estate liquidity"
                    required
                  />
                </div>
              </div>

              <div className="rounded-[10px] border border-border p-4">
                <label className="flex items-start gap-3 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1 h-4 w-4 accent-emerald-500"
                    checked={personal.isPep}
                    onChange={e => setPersonal({ ...personal, isPep: e.target.checked })}
                  />
                  <div>
                    <span className="font-semibold">Politically Exposed Person (PEP) Declaration</span>
                    <p className="text-xs text-muted">
                      Check this box if you, a direct family member, or close associate holds a prominent public function (triggers Enhanced Due Diligence).
                    </p>
                  </div>
                </label>
                {personal.isPep && (
                  <div className="mt-3">
                    <label className="label">PEP Function / Title Details</label>
                    <input
                      className="input"
                      value={personal.pepDetails}
                      onChange={e => setPersonal({ ...personal, pepDetails: e.target.value })}
                      placeholder="Organization, governmental body, role held, jurisdiction"
                    />
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <label className="label">Legal Entity Name</label>
                  <input
                    className="input"
                    value={corporate.legalName}
                    onChange={e => setCorporate({ ...corporate, legalName: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Registration / Company Number</label>
                  <input
                    className="input"
                    value={corporate.registrationNumber}
                    onChange={e => setCorporate({ ...corporate, registrationNumber: e.target.value })}
                    placeholder="e.g. DE-881923"
                    required
                  />
                </div>
                <div>
                  <label className="label">Incorporation Jurisdiction</label>
                  <input
                    className="input"
                    value={corporate.incorporationJurisdiction}
                    onChange={e => setCorporate({ ...corporate, incorporationJurisdiction: e.target.value })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Industry / Business Sector</label>
                  <input
                    className="input"
                    value={corporate.industry}
                    onChange={e => setCorporate({ ...corporate, industry: e.target.value })}
                    placeholder="e.g. Technology, Manufacturing, Commercial Services"
                    required
                  />
                </div>
                <div>
                  <label className="label">Year Established</label>
                  <input
                    className="input"
                    type="number"
                    value={corporate.foundedYear}
                    onChange={e => setCorporate({ ...corporate, foundedYear: Number(e.target.value) })}
                    required
                  />
                </div>
                <div>
                  <label className="label">Expected Monthly Sweep / Transaction Volume (USD)</label>
                  <input
                    className="input"
                    type="number"
                    value={corporate.expectedMonthlyVolume}
                    onChange={e => setCorporate({ ...corporate, expectedMonthlyVolume: Number(e.target.value) })}
                    required
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Registered Office Address</label>
                  <input
                    className="input"
                    value={corporate.registeredAddress}
                    onChange={e => setCorporate({ ...corporate, registeredAddress: e.target.value })}
                    required
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Corporate Structure & Ownership Architecture</label>
                  <input
                    className="input"
                    value={corporate.corporateStructure}
                    onChange={e => setCorporate({ ...corporate, corporateStructure: e.target.value })}
                    placeholder="e.g. Single operating entity, holding company, multi-tiered trust structure"
                  />
                </div>
                <div className="md:col-span-2">
                  <label className="label">Source of Entity Operating Cash Flow</label>
                  <input
                    className="input"
                    value={corporate.sourceOfFunds}
                    onChange={e => setCorporate({ ...corporate, sourceOfFunds: e.target.value })}
                    required
                  />
                </div>
              </div>

              {/* Ultimate Beneficial Owners (UBO) */}
              <div className="rounded-[10px] border border-border p-4 space-y-4 bg-raised/40">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold">Ultimate Beneficial Owners (25%+ Shareholding)</div>
                    <div className="text-xs text-muted">FATF/AML Look-Through Requirement</div>
                  </div>
                  <button type="button" className="btn-ghost text-xs" onClick={addOwner}>
                    + Add Beneficial Owner
                  </button>
                </div>

                <div className="space-y-3">
                  {corporate.beneficialOwners.map((owner, idx) => (
                    <div key={idx} className="rounded-[10px] border border-border bg-surface p-3 space-y-3 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-bold">UBO #{idx + 1}</span>
                        {corporate.beneficialOwners.length > 1 && (
                          <button type="button" className="text-red-500 hover:underline" onClick={() => removeOwner(idx)}>
                            Remove
                          </button>
                        )}
                      </div>
                      <div className="grid gap-2 sm:grid-cols-4">
                        <input
                          className="input !py-1 text-xs"
                          placeholder="Full Name"
                          value={owner.name}
                          onChange={e => updateOwner(idx, { name: e.target.value })}
                        />
                        <input
                          className="input !py-1 text-xs"
                          type="number"
                          placeholder="Ownership % (e.g. 50)"
                          value={owner.ownershipPct}
                          onChange={e => updateOwner(idx, { ownershipPct: Number(e.target.value) })}
                        />
                        <input
                          className="input !py-1 text-xs"
                          placeholder="Nationality"
                          value={owner.nationality}
                          onChange={e => updateOwner(idx, { nationality: e.target.value })}
                        />
                        <input
                          className="input !py-1 text-xs"
                          placeholder="Residential Country / Address"
                          value={owner.address}
                          onChange={e => updateOwner(idx, { address: e.target.value })}
                        />
                      </div>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          className="accent-emerald-500"
                          checked={owner.isPep}
                          onChange={e => updateOwner(idx, { isPep: e.target.checked })}
                        />
                        <span>Is Politically Exposed Person (PEP)</span>
                      </label>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-between pt-2">
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setStep(0)}>
              <ArrowLeft className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Back
            </button>
            <button type="button" className="btn-primary inline-flex items-center gap-1.5" onClick={() => setStep(2)}>
              Proceed to Document Uploads <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}

      {/* STAGE 1b: Document Vault & Declarations */}
      {step === 2 && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            submitMutation.mutate();
          }}
          className="card space-y-6 p-6"
        >
          <div>
            <h2 className="text-lg font-bold">Document Vault & Compliance Attestations</h2>
            <p className="text-xs text-muted">
              All documents are cryptographically hashed, timestamped, and stored in an immutable audit ledger.
            </p>
          </div>

          <div className="rounded-[10px] border border-border p-4 bg-raised/40 space-y-4">
            <div className="text-sm font-bold">Required Documentation Checklist</div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(REQUIRED_DOCS[entityType] ?? []).map(r => {
                const uploaded = selectedDocs.some(d => d.category === r.category);
                return (
                  <div key={r.category} className="rounded-[10px] border border-border bg-surface p-3 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{r.label}</span>
                      <Badge tone={uploaded ? 'green' : 'gold'}>{uploaded ? 'Attached' : 'Required'}</Badge>
                    </div>
                    <p className="mt-1 text-muted">{r.desc}</p>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <span className="max-w-xs [&>div>button]:!py-1.5 [&>div>button]:text-xs">
                <Combobox
                  value={docCategory}
                  onChange={v => setDocCategory(v as OnboardingDocument['category'])}
                  ariaLabel="Document category"
                  options={(REQUIRED_DOCS[entityType] ?? []).map(r => ({ value: r.category, label: r.label }))}
                />
              </span>
              <label className="btn-ghost inline-flex cursor-pointer items-center gap-1.5 text-xs">
                <Paperclip className="h-4 w-4" strokeWidth={2} aria-hidden="true" /> Attach File
                <input type="file" className="hidden" multiple onChange={e => handleFiles(e.target.files)} />
              </label>
            </div>

            {selectedDocs.length > 0 && (
              <div className="space-y-1 pt-1 text-xs">
                <div className="font-semibold text-muted">Attached Documents ({selectedDocs.length}):</div>
                {selectedDocs.map((d, i) => (
                  <div key={i} className="flex items-center justify-between rounded-lg bg-surface px-3 py-1.5">
                    <span>
                      {d.name} ({d.category})
                    </span>
                    <span className="text-muted">{(d.size / 1024).toFixed(0)} KB</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Declarations */}
          <div className="space-y-3 rounded-[10px] border border-border p-4 bg-raised/20 text-xs">
            <div className="font-bold text-sm">Regulatory Declarations</div>

            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                className="mt-0.5 accent-emerald-500"
                checked={declarations.accurate}
                onChange={e => setDeclarations({ ...declarations, accurate: e.target.checked })}
                required
              />
              <span>
                I certify that all information, documents, and identity disclosures provided are authentic, accurate, and up to date.
              </span>
            </label>

            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                className="mt-0.5 accent-emerald-500"
                checked={declarations.sanctions}
                onChange={e => setDeclarations({ ...declarations, sanctions: e.target.checked })}
                required
              />
              <span>
                I declare that neither the entity nor any beneficial owner is subject to OFAC, UN, EU, UK HMT, or PCMLTFA sanctions regimes.
              </span>
            </label>

            <label className="flex items-start gap-2.5">
              <input
                type="checkbox"
                className="mt-0.5 accent-emerald-500"
                checked={declarations.beneficialOwnership}
                onChange={e => setDeclarations({ ...declarations, beneficialOwnership: e.target.checked })}
                required
              />
              <span>
                I confirm full look-through beneficial ownership disclosure and authorize automated KYC/AML verification checks.
              </span>
            </label>
          </div>

          <div className="flex justify-between pt-2">
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setStep(1)}>
              <ArrowLeft className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Back
            </button>
            <button
              className="btn-primary inline-flex items-center gap-1.5"
              disabled={submitMutation.isPending || missingDocCategories.length > 0 || isLocked}
            >
              {submitMutation.isPending ? 'Running Automated Verification Engine…' : <span className="inline-flex items-center gap-1.5">Submit for Verification <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span>}
            </button>
          </div>
        </form>
      )}

      {/* STAGE 2-3 & EDD: Automated Checks & Risk Scoring */}
      {step === 3 && (
        <div className="card space-y-6 p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold">Stage 2 & 3: Automated Verification & Risk Tiering</h2>
              <p className="text-xs text-muted">Biometric, document forensic, sanctions, PEP, and entity registry results.</p>
            </div>
            {application.riskTier && (
              <Badge tone={TIER_STYLE[application.riskTier].badge as any}>
                {TIER_STYLE[application.riskTier].label}
              </Badge>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Risk Score"
              value={`${application.riskScore ?? 0} / 100`}
              sub={application.riskTier ? TIER_STYLE[application.riskTier].refresh : 'Unscored'}
              icon="⚖"
            />
            <StatCard
              label="Enhanced Due Diligence"
              value={application.requiresEdd ? 'Triggered' : 'Standard CDD'}
              sub={application.requiresEdd ? 'Manual compliance review active' : 'Automated processing enabled'}
              icon="🔍"
            />
            <StatCard
              label="Checks Passed"
              value={`${application.checks.filter(c => c.status === 'passed').length}/${application.checks.length}`}
              sub={`${application.checks.filter(c => c.status === 'flagged').length} flagged review signals`}
              icon="✓"
            />
          </div>

          {/* Verification checks list */}
          <div className="space-y-3">
            <div className="text-sm font-bold">Automated Verification Audit Breakdown</div>
            <div className="divide-y divide-border rounded-[10px] border border-border">
              {application.checks.map(c => (
                <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 p-3.5 text-xs">
                  <div>
                    <div className="font-semibold text-text">{c.label}</div>
                    <div className="text-muted">{c.detail}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StateBadge lifecycle="onboardingCheck" state={c.status} />
                    <span className="text-[10px] text-muted">{fmtDate(c.checkedAt)}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {application.status === 'edd_review' && (
            <div className="rounded-[10px] border border-yellow-500/40 bg-yellow-500/10 p-5 text-sm space-y-2">
              <div className="font-bold text-yellow-600">Stage 4: Enhanced Due Diligence (EDD) In Progress</div>
              <p className="text-xs text-muted leading-relaxed">
                Your file has been routed to our compliance review team per regulatory policy (e.g. PEP declaration, high monthly transaction baseline, or corporate structural review). No funds may be swept or transferred until compliance sign-off is completed.
              </p>
            </div>
          )}

          <div className="flex justify-between pt-2">
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setStep(2)}>
              <ArrowLeft className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Review Submitted Data
            </button>
            {application.status === 'bank_verification' && (
              <button type="button" className="btn-primary inline-flex items-center gap-1.5" onClick={() => setStep(4)}>
                Proceed to Bank Source Verification <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
      )}

      {/* STAGE 5: Bank Account Linking & Fund Source Verification */}
      {step === 4 && (
        <form
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            bankMutation.mutate();
          }}
          className="card space-y-6 p-6"
        >
          <div>
            <h2 className="text-lg font-bold">Stage 5: Bank Account & Fund Source Verification</h2>
            <p className="text-xs text-muted">
              Verifies that bank accounts linked for automated sweeps exactly match the verified KYC/KYB identity to prevent straw accounts and third-party fund layering.
            </p>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="label">Expected Legal Identity (From Verified File)</label>
              <div className="rounded-[10px] border border-border bg-raised px-4 py-2.5 text-sm font-semibold">
                {entityType === 'individual'
                  ? application.personal?.fullLegalName || user?.name
                  : application.corporate?.legalName || user?.organization}
              </div>
            </div>

            <div>
              <label className="label">Bank Account Holder Name (From Bank Statement)</label>
              <input
                className="input"
                value={bankHolderName}
                onChange={e => setBankHolderName(e.target.value)}
                placeholder="e.g. Northwind Trading Co. LLC"
                required
              />
            </div>
          </div>

          <div className="rounded-[10px] border border-border bg-raised/40 p-4 text-xs space-y-2 text-muted">
            <div className="font-semibold text-text">Regulatory Fund Source Policy:</div>
            <div>• Third-party bank sweeping is strictly prohibited under AML CDD rules.</div>
            <div>• Micro-deposits and automated aggregator checks verify authorized operating control.</div>
          </div>

          <div className="flex justify-between pt-2">
            <button type="button" className="btn-ghost inline-flex items-center gap-1.5" onClick={() => setStep(3)}>
              <ArrowLeft className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />Back
            </button>
            <button className="btn-primary inline-flex items-center gap-1.5" disabled={bankMutation.isPending || !bankHolderName.trim()}>
              {bankMutation.isPending ? 'Verifying Bank Identity…' : <span className="inline-flex items-center gap-1.5">Verify &amp; Activate Account <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" /></span>}
            </button>
          </div>
        </form>
      )}

      {/* STAGE 6: Final Verified State */}
      {step === 5 && (
        <div className="card space-y-6 p-6 text-center">
          {application.status === 'approved' ? (
            <div className="space-y-4 py-4">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-accent/20 text-accent">
                <Check className="h-8 w-8" strokeWidth={2} aria-hidden="true" />
              </div>
              <div>
                <h2 className="text-xl font-bold">Verified — Active</h2>
                <p className="text-xs text-muted max-w-md mx-auto mt-1">
                  Your identity, entity records, and bank source verification have met all compliance requirements. Sweeps, investments, and wallet operations are now fully unlocked.
                </p>
              </div>

              <div className="max-w-md mx-auto grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-[10px] bg-raised p-3 text-left">
                  <div className="text-muted">Assigned Risk Tier</div>
                  <div className="font-bold mt-0.5">Tier {application.riskTier ?? 1}</div>
                </div>
                <div className="rounded-[10px] bg-raised p-3 text-left">
                  <div className="text-muted">Next Periodic Re-KYC</div>
                  <div className="font-bold mt-0.5">
                    {application.nextVerificationDue ? new Date(application.nextVerificationDue).toLocaleDateString() : 'Annual'}
                  </div>
                </div>
              </div>

              <div className="pt-4 flex justify-center gap-3">
                <Link to="/app" className="btn-primary inline-flex items-center gap-1.5">
                  Go to Dashboard <ArrowRight className="h-4 w-4" strokeWidth={2.5} aria-hidden="true" />
                </Link>
                <Link to="/app/rules" className="btn-ghost">
                  Configure Sweep Rules
                </Link>
              </div>
            </div>
          ) : (
            <div className="space-y-4 py-4">
              <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-red-500/20 text-red-500">
                <X className="h-8 w-8" strokeWidth={2} aria-hidden="true" />
              </div>
              <h2 className="text-xl font-bold">Onboarding Restricted</h2>
              <p className="text-xs text-muted max-w-md mx-auto">
                Compliance requirements could not be satisfied. Contact compliance support at support@sweep.pro for further review.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
