import React, { useState, useEffect, useMemo, useRef, Suspense } from 'react';
import { screenOnDemand } from './lib/screenOnDemand';
import { useVersionCheck } from './lib/useVersionCheck';
import { Driver, Vehicle, InspectionCheckItem, InspectionPhoto, InspectionRecord, AdminUser } from './types';
import { Navbar } from './components/Navbar';
import { DriverAuth } from './components/DriverApp/DriverAuth';
import { QrVehicleConfirm } from './components/DriverApp/QrVehicleConfirm';
import { LorryMoveCard } from './components/DriverApp/LorryMoveCard';
import { Checklist10Points } from './components/DriverApp/Checklist10Points';
import { DeclarationAndSubmit } from './components/DriverApp/DeclarationAndSubmit';
import { InspectionCertificate } from './components/DriverApp/InspectionCertificate';
import { AdminAuth } from './components/AdminPortal/AdminAuth';
import { PreviewBanner } from './components/PreviewBanner';
import { fetchVehicleByPlate, checkDriverDailyInspection, checkVehicleDailyInspection, clearAuthToken, setActiveAuthRole, getAuthToken, STAFF_SIGNED_OUT, type DriverDailyCheckResponse } from './lib/api';
import { saveDriverDraft, loadDriverDraft, clearDriverDraft, draftRejectReason, tokenClaims, WAITS_FOR_SIGN_IN, type DriverDraft } from './lib/driverDraft';
import { SignInEnded } from './lib/photoUploads';
import { usePhotoUploads } from './lib/usePhotoUploads';
import { randomId } from './lib/randomId';
import { klDate } from './lib/klTime';
import { syncPublicBaseUrlFromServer } from './lib/publicUrl';
import { loadResolvedChecklist, builtInResolvedChecklist } from './lib/checklistClient';
import { createInspectionItems, type ResolvedChecklist } from './lib/checklistModel';
import { Smartphone, LayoutDashboard, Truck, ClipboardList, Send, FileCheck, ArrowLeft, ArrowRight, ShieldCheck, Users, AlertTriangle, HardDrive, TrendingUp, Route, UserCheck, AlertOctagon, ListChecks, Mail, BookOpen, Wrench, CircleParking, MapPinned } from 'lucide-react';

// Downloaded when they are opened: a driver's phone never needs the admin screens
const FleetOverview = screenOnDemand(() => import('./components/AdminPortal/FleetOverview'), 'FleetOverview');
const DriverManagement = screenOnDemand(() => import('./components/AdminPortal/DriverManagement'), 'DriverManagement');
const InspectionHistory = screenOnDemand(() => import('./components/AdminPortal/InspectionHistory'), 'InspectionHistory');
const BulkManager = screenOnDemand(() => import('./components/AdminPortal/BulkManager'), 'BulkManager');
const QrCodeGenerator = screenOnDemand(() => import('./components/AdminPortal/QrCodeGenerator'), 'QrCodeGenerator');
const AuditLogViewer = screenOnDemand(() => import('./components/AdminPortal/AuditLogViewer'), 'AuditLogViewer');
const BackupRetentionManager = screenOnDemand(() => import('./components/AdminPortal/BackupRetentionManager'), 'BackupRetentionManager');
const ExecutiveDashboard = screenOnDemand(() => import('./components/AdminPortal/ExecutiveDashboard'), 'ExecutiveDashboard');
const OperationsManager = screenOnDemand(() => import('./components/AdminPortal/OperationsManager'), 'OperationsManager');
const UserManagement = screenOnDemand(() => import('./components/AdminPortal/UserManagement'), 'UserManagement');
const ChecklistManager = screenOnDemand(() => import('./components/AdminPortal/ChecklistManager'), 'ChecklistManager');
const EmailReports = screenOnDemand(() => import('./components/AdminPortal/EmailReports'), 'EmailReports');
const DriverQaPatternReport = screenOnDemand(() => import('./components/AdminPortal/DriverQaPatternReport'), 'DriverQaPatternReport');
const UserManual = screenOnDemand(() => import('./components/AdminPortal/UserManual'), 'UserManual');
const MaintenanceHub = screenOnDemand(() => import('./components/AdminPortal/Maintenance/MaintenanceHub'), 'MaintenanceHub');
const TruckStatus = screenOnDemand(() => import('./components/AdminPortal/TruckStatus'), 'TruckStatus');
const TrackingHub = screenOnDemand(() => import('./components/AdminPortal/Tracking/TrackingHub'), 'TrackingHub');

/** Plate and sticker code of the QR link the page was opened with */
function readQrLink(): { plate: string; token: string } {
  const query = new URLSearchParams(window.location.search);
  return { plate: query.get('plate') || '', token: (query.get('token') || query.get('qrToken') || query.get('t') || '').trim() };
}

export default function App() {
  // Check if opened from a Driver QR code scan (?plate=XXX or ?view=driver or ?certId=XXX)
  const isDriverQrScan = () => {
    if (typeof window === 'undefined') return false;
    const params = new URLSearchParams(window.location.search);
    return Boolean(params.get('plate') || params.get('certId') || params.get('view') === 'driver');
  };

  // Direct link / 192.168.1.80 defaults directly to ADMIN login. Only QR code scans default to DRIVER login.
  const [currentView, setCurrentView] = useState<'driver' | 'admin'>(() => {
    return isDriverQrScan() ? 'driver' : 'admin';
  });

  // Keep API calls on the token that belongs to the view being shown (admin vs driver)
  setActiveAuthRole(currentView);

  type AdminTab = 'analytics' | 'fleet' | 'truck_status' | 'tracking' | 'drivers' | 'operations' | 'history' | 'qa_pattern' | 'bulk' | 'qr' | 'logs' | 'backup' | 'checklist' | 'email_reports' | 'maintenance' | 'users' | 'manual';

  const ALL_ADMIN_TABS: { id: AdminTab; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'analytics', label: 'Executive Analytics', icon: TrendingUp },
    { id: 'fleet', label: 'Vehicles Catalog', icon: Truck },
    { id: 'truck_status', label: 'Truck Status', icon: CircleParking },
    { id: 'tracking', label: 'GPS Tracking', icon: MapPinned },
    { id: 'drivers', label: 'Drivers & Accounts', icon: Users },
    { id: 'operations', label: 'Manage Route, Depo, Region', icon: Route },
    { id: 'history', label: 'Inspection Audit & Export', icon: ClipboardList },
    { id: 'qa_pattern', label: 'Driver QA & Patterns', icon: AlertOctagon },
    { id: 'bulk', label: 'Bulk Upload & Auto-QR', icon: Send },
    { id: 'qr', label: 'QR Label Generator', icon: FileCheck },
    { id: 'logs', label: 'Security Audit Logs', icon: ShieldCheck },
    { id: 'backup', label: 'Daily Backup', icon: HardDrive },
    { id: 'checklist', label: 'Checklist Manager', icon: ListChecks },
    { id: 'email_reports', label: 'Email Reports', icon: Mail },
    { id: 'maintenance', label: 'Maintenance', icon: Wrench },
    { id: 'users', label: 'User Management & RBAC', icon: UserCheck },
  ];

  const [adminTab, setAdminTab] = useState<AdminTab>('analytics');
  // A defect's "Inspection audit" link: open that inspection in the Inspection Audit tab
  const [auditFocus, setAuditFocus] = useState<{ id: string; plate: string } | null>(null);

  // Admin Auth State (session persisted so refresh on 192.168.1.80 maintains admin session)
  const [activeAdmin, setActiveAdmin] = useState<AdminUser | null>(() => {
    if (typeof window !== 'undefined') {
      try {
        const saved = sessionStorage.getItem('FLEET_ACTIVE_ADMIN');
        if (saved) return JSON.parse(saved);
      } catch {}
    }
    return null;
  });

  // Calculate tabs accessible by current user based on RBAC permission matrix
  const permittedTabs = useMemo<AdminTab[]>(() => {
    if (!activeAdmin) return [];
    if (activeAdmin.role === 'Global Admin' || activeAdmin.username === 'steve') {
      return [...ALL_ADMIN_TABS.map(t => t.id), 'manual'];
    }
    const perms = activeAdmin.permissions || [];
    // Any of the maintenance permissions opens the Maintenance tab (it shows only what the role may use)
    const MAINT = ['maintenance', 'maintenance_tech', 'maintenance_setup', 'inventory'];
    const valid = ALL_ADMIN_TABS.map(t => t.id).filter(id => perms.includes(id) || (id === 'maintenance' && MAINT.some(m => perms.includes(m))));
    // The User Manual is open to every staff account
    return [...valid, 'manual'];
  }, [activeAdmin]);

  // Auto-switch to first permitted tab if active tab is restricted by RBAC
  useEffect(() => {
    if (activeAdmin && permittedTabs.length > 0 && !permittedTabs.includes(adminTab)) {
      setAdminTab(permittedTabs[0]);
    }
  }, [activeAdmin, permittedTabs, adminTab]);

  // Driver App State
  const [activeDriver, setActiveDriver] = useState<Driver | null>(null);
  const [selectedVehicle, setSelectedVehicle] = useState<Vehicle | null>(null);
  // The vehicle of the QR link (?plate=...). The vehicle step shows when it is still loading.
  const [qrLink, setQrLink] = useState(readQrLink);
  const [qrVehicleLoading, setQrVehicleLoading] = useState<boolean>(false);
  // This position may inspect a truck that was already inspected today (Inspection Limits setup)
  const [quota, setQuota] = useState<{ done: number; max: number } | null>(null);
  const [canRecheck, setCanRecheck] = useState<boolean>(false);
  const [driverStep, setDriverStep] = useState<'auth' | 'scanner' | 'checklist' | 'declaration' | 'certificate'>('auth');
  // The checklist card the driver is on (kept so a reloaded page reopens the same card)
  const [cardIndex, setCardIndex] = useState<number>(0);
  // While the saved inspection (if any) is being read back after a page reload
  const [draftRestoring, setDraftRestoring] = useState<boolean>(() => isDriverQrScan());
  const [draftRestored, setDraftRestored] = useState<boolean>(false);

  // A new deploy is picked up automatically, but only when a driver is not mid-inspection
  // (login / QR scan screens). Everywhere else a banner offers a manual refresh instead.
  const { updateAvailable, reload: reloadForUpdate } = useVersionCheck(
    currentView === 'driver' && (driverStep === 'auth' || driverStep === 'scanner')
  );
  
  // The cards of the current inspection (from the published checklist when the vehicle was
  // chosen). Kept for the whole inspection, so publishing a new version mid-way changes nothing.
  const [resolvedChecklist, setResolvedChecklist] = useState<ResolvedChecklist>(() => builtInResolvedChecklist(null));

  const createInitialChecklist = createInspectionItems;

  const [checklistItems, setChecklistItems] = useState<InspectionCheckItem[]>(() =>
    createInitialChecklist(resolvedChecklist)
  );
  const [photos, setPhotos] = useState<InspectionPhoto[]>([]);
  const [submissionId, setSubmissionId] = useState<string>('');
  const photoUploads = usePhotoUploads(photos, setPhotos, Boolean(activeDriver) && (driverStep === 'checklist' || driverStep === 'declaration'));
  // Shown on the sign-in screens when a session ended by itself
  const [driverNotice, setDriverNotice] = useState<string>('');
  const [staffNotice, setStaffNotice] = useState<string>('');
  const [completedRecord, setCompletedRecord] = useState<InspectionRecord | null>(null);
  const [photoAlertMessage, setPhotoAlertMessage] = useState<string>('');

  const handleProceedToDeclaration = () => {
    // Check if every checkpoint has satisfied its photo requirement (Feeder: 15 photos on weekdays / 16 on Saturday, Sales truck: Mon-Fri 6 photos / Saturday 16 photos)
    for (const item of checklistItems) {
      const required = resolvedChecklist.items.find((i) => i.id === item.id)?.requiredPhotos || 0;
      const count = photos.filter(p => p.itemId === item.id).length;
      if (count < required) {
        setPhotoAlertMessage(`Checkpoint #${item.code} (${item.title}) requires ${required} photo(s). Currently taken: ${count}`);
        return;
      }
    }

    // Check dashboard check answers
    const dashItem = checklistItems.find(i => i.id === 'dashboard_warnings');
    if (dashItem) {
      if (dashItem.status === 'Fail' && (!dashItem.defectNote || !dashItem.defectNote.trim())) {
        setPhotoAlertMessage('Dashboard checkpoint is marked as Defect (Fail). Please enter a defect remark.');
        return;
      }
    }

    setPhotoAlertMessage('');
    setDriverStep('declaration');
  };

  // Sync public ngrok URL from server & Deep-link check for QR code scanning (?plate=XXX)
  useEffect(() => {
    // Sync public base URL (e.g. ngrok tunnel domain)
    syncPublicBaseUrlFromServer().catch(() => {});

    // If driver scanned a vehicle QR code with plate or certId
    if (isDriverQrScan()) {
      setCurrentView('driver');
      setDriverStep('auth');
      if (qrLink.plate) loadQrVehicle();
      restoreDriverDraft(qrLink.plate || null).finally(() => setDraftRestoring(false));
    } else {
      // Direct access (e.g. http://192.168.1.80:3000/ or root link)
      setCurrentView('admin');
    }
  }, []);

  // Loads the vehicle named in the QR link. Safe to call again (retry).
  const loadQrVehicle = () => {
    setQrVehicleLoading(true);
    fetchVehicleByPlate(qrLink.plate, qrLink.token)
      .then((v) => {
        if (!v) return;
        if (qrLink.token && !v.qrVerified) {
          console.warn(`[Security] Direct URL access for ${qrLink.plate} supplied mismatched security token.`);
        }
        setSelectedVehicle(v);
      })
      .catch(() => {})
      .finally(() => setQrVehicleLoading(false));
  };

  /**
   * Puts the driver back where they were: the phone may unload the page while the camera app is
   * open. Also after signing in again, because an inspection waits on the phone when the sign-in
   * ended half way. False when there was nothing to go back to.
   */
  const restoreDriverDraft = async (
    urlPlate: string | null,
    now?: { driver: Driver; quota: DriverDraft['quota']; canRecheck: boolean }
  ): Promise<boolean> => {
    const draft = await loadDriverDraft();
    if (!draft) return false;
    const reason = draftRejectReason(draft, { now: Date.now(), token: getAuthToken('driver'), urlPlate });
    if (reason) {
      if (!WAITS_FOR_SIGN_IN.includes(reason)) clearDriverDraft();
      return false;
    }
    const { driver, quota, canRecheck } = now || draft;
    setActiveDriver(driver);
    setQuota(quota);
    setCanRecheck(canRecheck);
    if (draft.vehicle) setSelectedVehicle(draft.vehicle);
    if (draft.checklist) setResolvedChecklist(draft.checklist);
    setChecklistItems(draft.items);
    setPhotos(draft.photos.map((p) => (p.key ? p : { ...p, key: randomId() })));
    setSubmissionId(draft.submissionId || randomId());
    setCardIndex(draft.cardIndex || 0);
    setDriverStep(draft.step);
    setDraftRestored(true);
    return true;
  };

  // The page was opened without a QR link and the driver screen is opened now: a saved inspection
  // is restored here as well
  const lookedForDraft = useRef<boolean>(isDriverQrScan());
  useEffect(() => {
    if (currentView !== 'driver' || lookedForDraft.current) return;
    lookedForDraft.current = true;
    if (driverStep !== 'auth' || activeDriver) return;
    setDraftRestoring(true);
    restoreDriverDraft(null).finally(() => setDraftRestoring(false));
  }, [currentView]);

  // Keep the inspection in progress on the phone (see lib/driverDraft.ts)
  const latestDraft = useRef<DriverDraft | null>(null);
  useEffect(() => {
    if (currentView !== 'driver' || draftRestoring) return;
    const step = driverStep;
    const sub = tokenClaims(getAuthToken('driver'))?.sub;
    if (!activeDriver || !sub || (step !== 'scanner' && step !== 'checklist' && step !== 'declaration')) {
      latestDraft.current = null;
      // A finished inspection removes the saved one (signing out does so itself). At the sign-in
      // step there can still be one that waits to be restored.
      if (step === 'certificate') clearDriverDraft();
      return;
    }
    const draft: DriverDraft = {
      version: 1,
      savedAt: Date.now(),
      day: klDate(),
      tokenSub: sub,
      step,
      driver: activeDriver,
      vehicle: selectedVehicle,
      checklist: step === 'scanner' ? null : resolvedChecklist,
      items: step === 'scanner' ? [] : checklistItems,
      photos: step === 'scanner' ? [] : photos,
      submissionId,
      cardIndex,
      quota,
      canRecheck,
    };
    latestDraft.current = draft;
    const t = setTimeout(() => saveDriverDraft(draft), 150);
    return () => clearTimeout(t);
  }, [currentView, draftRestoring, driverStep, activeDriver, selectedVehicle, resolvedChecklist, checklistItems, photos, submissionId, cardIndex, quota, canRecheck]);

  // Save at once when the page is hidden (camera app opening, phone locked, app switched)
  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden' && latestDraft.current) saveDriverDraft({ ...latestDraft.current, savedAt: Date.now() });
    };
    document.addEventListener('visibilitychange', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, []);

  const handleDriverAuthenticated = async (driver: Driver, daily: DriverDailyCheckResponse) => {
    const now = {
      driver,
      quota: daily.maxAllowed ? { done: daily.inspectionCount || 0, max: daily.maxAllowed } : null,
      canRecheck: Boolean(daily.canRecheck),
    };
    setDriverNotice('');
    if (await restoreDriverDraft(qrLink.plate || null, now)) return;
    setQuota(now.quota);
    setCanRecheck(now.canRecheck);
    setActiveDriver(driver);
    // Step 1 always shows the scanned vehicle with a single Next button
    // (or scan instructions when no QR vehicle is bound). Next starts the checklist.
    setDriverStep('scanner');
  };

  // A new password, or a sign-in that is too old. The inspection stays on the phone and goes on
  // after signing in again.
  const handleDriverSignInEnded = async () => {
    const draft = latestDraft.current;
    latestDraft.current = null;
    if (draft) await saveDriverDraft({ ...draft, savedAt: Date.now() });
    clearAuthToken('driver');
    setActiveDriver(null);
    setDriverNotice('Your sign-in has ended. Please sign in again to go on. Your inspection and photos are still on this phone.');
    setDriverStep('auth');
  };

  const handleDriverLogout = () => {
    latestDraft.current = null;
    clearDriverDraft();
    clearAuthToken('driver');
    setActiveDriver(null);
    setSelectedVehicle(null);
    setCompletedRecord(null);
    setPhotos([]);
    setDriverStep('auth');
  };

  const handleAdminAuthenticated = (admin: AdminUser) => {
    setStaffNotice('');
    setActiveAdmin(admin);
    try {
      sessionStorage.setItem('FLEET_ACTIVE_ADMIN', JSON.stringify(admin));
    } catch {}
  };

  const handleAdminLogout = () => {
    clearAuthToken('admin');
    setActiveAdmin(null);
    try {
      sessionStorage.removeItem('FLEET_ACTIVE_ADMIN');
    } catch {}
  };

  // The server does not accept the staff session any more (new password, or older than a week)
  useEffect(() => {
    const onSignedOut = () => {
      setStaffNotice('Your sign-in has ended. Please sign in again.');
      handleAdminLogout();
    };
    window.addEventListener(STAFF_SIGNED_OUT, onSignedOut);
    return () => window.removeEventListener(STAFF_SIGNED_OUT, onSignedOut);
  }, []);

  const handleVehicleSelected = async (vehicle: Vehicle) => {
    // Something may have happened since signing in: an inspection by this driver on another phone,
    // or one of this truck by somebody else
    let checks: [DriverDailyCheckResponse | null, Awaited<ReturnType<typeof checkVehicleDailyInspection>> | null, ResolvedChecklist];
    try {
      checks = await Promise.all([
        checkDriverDailyInspection(activeDriver!.loginId).catch((err) => {
          if (err instanceof SignInEnded) throw err;
          return null;
        }),
        canRecheck ? null : checkVehicleDailyInspection(vehicle.vehicleNo).catch(() => null),
        loadResolvedChecklist(vehicle),
      ]);
    } catch {
      return handleDriverSignInEnded();
    }
    const [daily, truck, resolved] = checks;
    const done = daily?.hasReachedLimit && daily.inspection ? daily.inspection : truck?.hasInspectedToday ? truck.inspection : undefined;
    setSelectedVehicle(vehicle);
    if (done) {
      setCompletedRecord(done);
      setDriverStep('certificate');
      return;
    }

    setResolvedChecklist(resolved);
    setChecklistItems(createInitialChecklist(resolved));
    setPhotos([]);
    setSubmissionId(randomId());
    setCardIndex(0);
    setDriverStep('checklist');
  };

  const handleInspectionFinished = (record: InspectionRecord) => {
    setCompletedRecord(record);
    setQuota((q) => (q ? { ...q, done: q.done + 1 } : q));
    setDriverStep('certificate');
  };

  const handleStartNewInspection = () => {
    // The next vehicle must come from scanning its QR code (the old link was already used)
    setQrLink({ plate: '', token: '' });
    setSelectedVehicle(null);
    setCompletedRecord(null);
    setPhotos([]);
    const blank = builtInResolvedChecklist(null);
    setResolvedChecklist(blank);
    setChecklistItems(createInitialChecklist(blank));
    setDriverStep('scanner');
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-800 flex flex-col font-sans selection:bg-blue-500 selection:text-white w-full max-w-full overflow-x-hidden">
      {updateAvailable && (
        <div className="w-full bg-amber-500 text-white text-sm font-semibold px-4 py-2 flex items-center justify-between gap-3">
          <span>A new version is available. Finish what you are doing, then refresh.</span>
          <button
            type="button"
            onClick={reloadForUpdate}
            className="shrink-0 rounded-md bg-white/20 px-3 py-1 font-bold hover:bg-white/30"
          >
            Refresh
          </button>
        </div>
      )}
      {/* Header Bar */}
      <Navbar
        currentView={currentView}
        onViewChange={(v) => setCurrentView(v)}
        activeDriver={activeDriver}
        onDriverLogout={handleDriverLogout}
        activeAdmin={activeAdmin}
        onAdminLogout={handleAdminLogout}
        boundVehicle={selectedVehicle}
      />

      {/* Main Container */}
      <main className="flex-1 max-w-7xl w-full mx-auto p-3 sm:p-6 lg:p-8 overflow-x-hidden">
        {currentView !== 'driver' && activeAdmin && <PreviewBanner />}
        {currentView === 'driver' ? (
          /* ================= DRIVER INSPECTION APP ================= */
          <div className="space-y-4 sm:space-y-6">
            {/* Step Navigation Indicator (Shown during scanner and declaration) */}
            {activeDriver && driverStep !== 'certificate' && driverStep !== 'checklist' && (
              <div className="bg-white border border-slate-200 rounded-2xl p-3 sm:p-4 shadow-sm max-w-2xl mx-auto text-xs">
                {/* Mobile Compact Step Header */}
                <div className="sm:hidden flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <span className="w-6 h-6 rounded-full bg-blue-600 text-white font-bold text-xs flex items-center justify-center">
                      {driverStep === 'scanner' ? '1' : (driverStep as string) === 'checklist' ? '2' : '3'}
                    </span>
                    <span className="font-bold text-slate-900 text-xs">
                      {driverStep === 'scanner'
                        ? 'Step 1: Vehicle Assignment'
                        : (driverStep as string) === 'checklist'
                        ? `Step 2: ${checklistItems.length}-Point Card Inspection`
                        : 'Step 3: Meter & Declaration'}
                    </span>
                  </div>
                  <span className="text-[11px] font-semibold text-slate-400">
                    {driverStep === 'scanner' ? '1/3' : (driverStep as string) === 'checklist' ? '2/3' : '3/3'}
                  </span>
                </div>

                {/* Desktop/Tablet Stepper */}
                <div className="hidden sm:flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <span className={`w-7 h-7 rounded-full flex items-center justify-center font-bold transition ${
                      driverStep === 'scanner' ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30' : 'bg-slate-100 text-slate-500'
                    }`}>
                      1
                    </span>
                    <span className={driverStep === 'scanner' ? 'font-bold text-blue-600' : 'text-slate-500 font-medium'}>
                      Step 1: Vehicle (scan QR)
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-300" />
                  <div className="flex items-center space-x-2">
                    <span className={`w-7 h-7 rounded-full flex items-center justify-center font-bold transition ${
                      (driverStep as string) === 'checklist' ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30' : 'bg-slate-100 text-slate-500'
                    }`}>
                      2
                    </span>
                    <span className={(driverStep as string) === 'checklist' ? 'font-bold text-blue-600' : 'text-slate-500 font-medium'}>
                      Step 2: Card Inspection ({checklistItems.length} Cards)
                    </span>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-300" />
                  <div className="flex items-center space-x-2">
                    <span className={`w-7 h-7 rounded-full flex items-center justify-center font-bold transition ${
                      driverStep === 'declaration' ? 'bg-blue-600 text-white shadow-sm shadow-blue-500/30' : 'bg-slate-100 text-slate-500'
                    }`}>
                      3
                    </span>
                    <span className={driverStep === 'declaration' ? 'font-bold text-blue-600' : 'text-slate-500 font-medium'}>
                      Step 3: Meter & Declaration
                    </span>
                  </div>
                </div>
              </div>
            )}

            {draftRestored && (driverStep === 'checklist' || driverStep === 'declaration') && (
              <div className="max-w-3xl mx-auto p-3 bg-emerald-50 border border-emerald-300 rounded-xl text-emerald-900 text-xs font-bold flex items-center justify-between">
                <span>Your inspection and photos were kept, please continue.</span>
                <button onClick={() => setDraftRestored(false)} className="text-emerald-700 font-bold ml-2 cursor-pointer p-1">✕</button>
              </div>
            )}

            {draftRestoring && (
              <div className="max-w-md mx-auto p-6 text-center text-sm text-slate-500">Loading…</div>
            )}

            {/* Step 1: Authentication */}
            {driverStep === 'auth' && !draftRestoring && (
              <DriverAuth
                onAuthenticated={handleDriverAuthenticated}
                boundVehicle={selectedVehicle}
                link={qrLink}
                notice={driverNotice}
                onViewCertificate={(record) => {
                  setCompletedRecord(record);
                  setDriverStep('certificate');
                }}
              />
            )}

            {/* Step 2: Vehicle Selection & QR Scanner */}
            {driverStep === 'scanner' && activeDriver && (
              <div className="space-y-4">
                <QrVehicleConfirm
                  activeDriver={activeDriver}
                  vehicle={selectedVehicle}
                  loading={qrVehicleLoading && !selectedVehicle}
                  onRetry={qrLink.plate && !selectedVehicle ? loadQrVehicle : undefined}
                  quota={quota}
                  onNext={handleVehicleSelected}
                />
                {/SPARE\s*FEEDER/i.test(activeDriver.designation || '') && <LorryMoveCard plate={selectedVehicle?.vehicleNo} />}
              </div>
            )}

            {/* Step 3: 10-Point Safety Checklist */}
            {driverStep === 'checklist' && activeDriver && selectedVehicle && (
              <div className="space-y-4">
                {photoAlertMessage && (
                  <div className="max-w-3xl mx-auto p-3.5 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-xs font-bold flex items-center justify-between shadow-xs">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                      <span>{photoAlertMessage}</span>
                    </div>
                    <button
                      onClick={() => setPhotoAlertMessage('')}
                      className="text-amber-700 hover:text-amber-900 font-bold ml-2 cursor-pointer p-1"
                    >
                      ✕
                    </button>
                  </div>
                )}

                <Checklist10Points
                  vehicle={selectedVehicle}
                  driver={activeDriver}
                  items={checklistItems}
                  checklist={resolvedChecklist}
                  onItemsChange={setChecklistItems}
                  onChange={setChecklistItems}
                  photos={photos}
                  onPhotosChange={setPhotos}
                  onProceed={handleProceedToDeclaration}
                  onInspectionCompleted={handleInspectionFinished}
                  initialCardIndex={cardIndex}
                  onCardIndexChange={setCardIndex}
                />
              </div>
            )}

            {/* Step 4: Declaration, Odometer & Fuel Log */}
            {driverStep === 'declaration' && activeDriver && selectedVehicle && (
              <div className="space-y-6">
                <div className="max-w-4xl mx-auto">
                  <button
                    onClick={() => setDriverStep('checklist')}
                    className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1.5 bg-white border border-slate-200 px-4 py-2 rounded-xl shadow-sm hover:bg-slate-50 transition cursor-pointer font-semibold"
                  >
                    <ArrowLeft className="w-4 h-4" />
                    <span>Back to 10-Point Checklist</span>
                  </button>
                </div>

                <DeclarationAndSubmit
                  vehicle={selectedVehicle}
                  driver={activeDriver}
                  items={checklistItems}
                  checklist={resolvedChecklist}
                  photos={photos}
                  uploads={photoUploads}
                  submissionId={submissionId}
                  onInspectionCompleted={handleInspectionFinished}
                  onSignInEnded={handleDriverSignInEnded}
                />
              </div>
            )}

            {/* Step 5: Digital Inspection Pass Certificate */}
            {driverStep === 'certificate' && completedRecord && (
              <InspectionCertificate
                record={completedRecord}
                onReset={handleStartNewInspection}
              />
            )}
          </div>
        ) : (
          /* ================= ADMIN & DISPATCHER PORTAL ================= */
          <div className="space-y-6">
            {!activeAdmin ? (
              <AdminAuth onAuthenticated={handleAdminAuthenticated} notice={staffNotice} />
            ) : (
              <>
                {/* Admin Sub-Tabs */}
                <div className="flex flex-wrap items-center gap-2 p-1.5 bg-white border border-slate-200 rounded-2xl shadow-sm no-print">
                  {permittedTabs.includes('analytics') && (
<button
                    onClick={() => setAdminTab('analytics')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'analytics' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <TrendingUp className="w-4 h-4" />
                    <span>Executive Analytics</span>
                  </button>
                  )}

                  {permittedTabs.includes('fleet') && (
<button
                    onClick={() => setAdminTab('fleet')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'fleet' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Truck className="w-4 h-4" />
                    <span>Vehicles Catalog</span>
                  </button>
                  )}

                  {permittedTabs.includes('truck_status') && (
                    <button
                      onClick={() => setAdminTab('truck_status')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'truck_status' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <CircleParking className="w-4 h-4" />
                      <span>Truck Status</span>
                    </button>
                  )}

                  {permittedTabs.includes('tracking') && (
                    <button
                      onClick={() => setAdminTab('tracking')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'tracking' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <MapPinned className="w-4 h-4" />
                      <span>GPS Tracking</span>
                    </button>
                  )}

                  {permittedTabs.includes('drivers') && (
<button
                    onClick={() => setAdminTab('drivers')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'drivers' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Users className="w-4 h-4" />
                    <span>Drivers & Accounts</span>
                  </button>
                  )}

                  {permittedTabs.includes('operations') && (
<button
                    onClick={() => setAdminTab('operations')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'operations' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Route className="w-4 h-4" />
                    <span>Manage Route, Depo, Region</span>
                  </button>
                  )}

                  {permittedTabs.includes('history') && (
<button
                    onClick={() => setAdminTab('history')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'history' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <ClipboardList className="w-4 h-4" />
                    <span>Inspection Audit & Export</span>
                  </button>
                  )}

                  {permittedTabs.includes('qa_pattern') && (
                    <button
                      onClick={() => setAdminTab('qa_pattern')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'qa_pattern' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <AlertOctagon className="w-4 h-4" />
                      <span>Driver QA & Patterns</span>
                    </button>
                  )}

                  {permittedTabs.includes('bulk') && (
                    <button
                      onClick={() => setAdminTab('bulk')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'bulk' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <Send className="w-4 h-4" />
                      <span>Bulk Upload & Auto-QR</span>
                    </button>
                  )}

                  {permittedTabs.includes('qr') && (
                    <button
                      onClick={() => setAdminTab('qr')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'qr' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <FileCheck className="w-4 h-4" />
                      <span>QR Label Generator</span>
                    </button>
                  )}

                  {permittedTabs.includes('logs') && (
                    <button
                      onClick={() => setAdminTab('logs')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'logs' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <ShieldCheck className="w-4 h-4" />
                      <span>Security Audit Logs</span>
                    </button>
                  )}

                  {permittedTabs.includes('backup') && (
                    <button
                      onClick={() => setAdminTab('backup')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'backup' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <HardDrive className="w-4 h-4" />
                      <span>Daily Backup</span>
                    </button>
                  )}
                  {permittedTabs.includes('checklist') && (
                    <button
                      onClick={() => setAdminTab('checklist')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'checklist' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <ListChecks className="w-4 h-4" />
                      <span>Checklist Manager</span>
                    </button>
                  )}
                  {permittedTabs.includes('email_reports') && (
                    <button
                      onClick={() => setAdminTab('email_reports')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'email_reports' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <Mail className="w-4 h-4" />
                      <span>Email Reports</span>
                    </button>
                  )}
                  {permittedTabs.includes('maintenance') && (
                    <button
                      onClick={() => setAdminTab('maintenance')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'maintenance' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <Wrench className="w-4 h-4" />
                      <span>Maintenance</span>
                    </button>
                  )}
                  {permittedTabs.includes('users') && (
                    <button
                      onClick={() => setAdminTab('users')}
                      className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                        adminTab === 'users' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                      }`}
                    >
                      <UserCheck className="w-4 h-4" />
                      <span>User Management & RBAC</span>
                    </button>
                  )}
                  <button
                    onClick={() => setAdminTab('manual')}
                    className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                      adminTab === 'manual' ? 'bg-blue-600 text-white shadow-md shadow-blue-500/20' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <BookOpen className="w-4 h-4" />
                    <span>User Manual</span>
                  </button>
                </div>

                {/* Sub-Tab View Rendering */}
                <Suspense fallback={<div className="p-10 text-center text-sm font-semibold text-slate-500">Loading…</div>}>
                {adminTab === 'analytics' && <ExecutiveDashboard />}
                {adminTab === 'fleet' && <FleetOverview />}
                {adminTab === 'truck_status' && permittedTabs.includes('truck_status') && <TruckStatus />}
                {adminTab === 'tracking' && permittedTabs.includes('tracking') && activeAdmin && <TrackingHub activeAdmin={activeAdmin} />}
                {adminTab === 'drivers' && <DriverManagement />}
                {adminTab === 'operations' && <OperationsManager />}
                {adminTab === 'history' && (
                  <InspectionHistory
                    onNavigateToQaReport={() => setAdminTab('qa_pattern')}
                    activeAdmin={activeAdmin}
                    focusInspection={auditFocus}
                    onFocusDone={() => setAuditFocus(null)}
                  />
                )}
                {adminTab === 'qa_pattern' && <DriverQaPatternReport />}
                {adminTab === 'bulk' && <BulkManager />}
                {adminTab === 'qr' && <QrCodeGenerator />}
                {adminTab === 'logs' && <AuditLogViewer />}
                {adminTab === 'backup' && <BackupRetentionManager />}
                {adminTab === 'checklist' && permittedTabs.includes('checklist') && <ChecklistManager activeAdmin={activeAdmin} />}
                {adminTab === 'email_reports' && permittedTabs.includes('email_reports') && <EmailReports />}
                {adminTab === 'maintenance' && permittedTabs.includes('maintenance') && activeAdmin && <MaintenanceHub activeAdmin={activeAdmin} onOpenInspection={permittedTabs.includes('history') ? (ref) => { setAuditFocus(ref); setAdminTab('history'); } : undefined} />}
                {adminTab === 'users' && permittedTabs.includes('users') && <UserManagement />}
                {adminTab === 'manual' && <UserManual activeAdmin={activeAdmin} />}
                </Suspense>
              </>
            )}
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-200 bg-white py-4 text-center text-xs text-slate-500 font-medium no-print">
        <p>Enterprise Pre-Trip Digital Fleet Inspection & Dispatch System • Real-Time GPS & Audit Engine</p>
      </footer>
    </div>
  );
}
