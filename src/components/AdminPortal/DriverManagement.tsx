import React, { useState, useEffect, useMemo } from 'react';
import { Driver, isMultiDepotRole, parseAssignedDepots, getDriverDepots } from '../../types';
import { fetchDrivers, fetchDepots, createDriver, updateDriver, deleteDriver } from '../../lib/api';
import {
  Users,
  Search,
  Plus,
  Edit2,
  Trash2,
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Phone,
  Building,
  CreditCard,
  CheckCircle2,
  XCircle,
  RefreshCw,
  X,
  UserCheck,
  Lock,
  Unlock,
  AlertCircle,
  FileSpreadsheet,
  Download,
  Wrench,
  ClipboardCheck,
} from 'lucide-react';
import { exportDriversToExcel } from '../../lib/accountExport';
import { DriverDataRepair } from './DriverDataRepair';
import { InspectionLimits } from './InspectionLimits';

const DESIGNATIONS: { value: string; label: string }[] = [
  { value: 'SALESMAN', label: 'SALESMAN' },
  { value: 'FEEDER', label: 'FEEDER' },
  { value: 'SPARE FEEDER', label: 'SPARE FEEDER' },
  { value: 'FEEDER SPV', label: 'FEEDER SPV' },
  { value: 'SPV', label: 'SPV / SUPERVISOR' },
  { value: 'SENIOR SPV', label: 'SENIOR SPV (multi-depot)' },
  { value: 'EXECUTIVE SPV', label: 'EXECUTIVE SPV (multi-depot)' },
  { value: 'DELIVERY', label: 'DELIVERY CREW' },
  { value: 'ATS', label: 'ATS' },
];

// A new driver starts completely blank: nothing to delete before typing
const EMPTY_DRIVER: Partial<Driver> = {
  name: '',
  employeeId: '',
  loginId: '',
  password: '',
  designation: '',
  depot: '',
  depotName: '',
  depots: '',
  phone: '',
  licenseType: '',
  status: 'A',
};

export const DriverManagement: React.FC = () => {
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [depotOptions, setDepotOptions] = useState<Array<{ code: string; name?: string; active?: boolean }>>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [search, setSearch] = useState<string>('');
  const [selectedDepot, setSelectedDepot] = useState<string>('ALL');
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [msg, setMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState<boolean>(false);
  const [modalMode, setModalMode] = useState<'create' | 'edit'>('create');
  const [currentDriver, setCurrentDriver] = useState<Partial<Driver>>(EMPTY_DRIVER);
  // Errors from saving are shown inside the modal (the page banner is hidden behind it)
  const [formError, setFormError] = useState<string>('');

  // Window Pagination State
  const [pageSize, setPageSize] = useState<number>(15);
  const [currentPage, setCurrentPage] = useState<number>(1);

  const totalPages = Math.ceil(drivers.length / pageSize) || 1;
  const paginatedDrivers = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return drivers.slice(start, start + pageSize);
  }, [drivers, currentPage, pageSize]);

  // Delete confirm modal
  const [driverToDelete, setDriverToDelete] = useState<Driver | null>(null);

  const loadDrivers = async () => {
    setLoading(true);
    try {
      const list = await fetchDrivers({
        depot: selectedDepot,
        status: selectedStatus,
        search,
      });
      setDrivers(list);
      setCurrentPage(1);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadDrivers();
  }, [selectedDepot, selectedStatus]);

  const [showLimits, setShowLimits] = useState<boolean>(false);
  const [showRepair, setShowRepair] = useState<boolean>(false);

  // Exports the whole roster (every depot, active and inactive), not just what the filters show
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const handleExport = async () => {
    setIsExporting(true);
    try {
      const all = await fetchDrivers();
      if (all.length === 0) {
        setMsg({ type: 'error', text: 'There are no driver accounts to export.' });
        return;
      }
      const count = exportDriversToExcel(all);
      setMsg({ type: 'success', text: `Exported ${count} driver accounts.` });
    } catch (err: any) {
      setMsg({ type: 'error', text: `Export failed: ${err?.message || 'unknown error'}` });
    } finally {
      setIsExporting(false);
    }
  };

  // Keep depot filter and assignment choices aligned with Manage Route, Depot, Region.
  useEffect(() => {
    let cancelled = false;
    Promise.all([
      fetchDepots().catch(() => []),
      fetchDrivers().catch(() => []),
    ]).then(([masterDepots, allDrivers]) => {
      if (cancelled) return;
      const byCode = new Map<string, { code: string; name?: string; active?: boolean }>();
      (masterDepots || []).forEach(depot => {
        const code = String(depot.code || depot.id || '').trim().toUpperCase();
        if (code) byCode.set(code, { code, name: depot.name || code, active: depot.active });
      });
      // Fall back to existing driver assignments only when no depot master data is available.
      if (byCode.size === 0) {
        (allDrivers || []).forEach(driver => {
          const code = String(driver.depot || '').trim().toUpperCase();
          if (code && !byCode.has(code)) byCode.set(code, { code, name: code });
        });
      }
      setDepotOptions(Array.from(byCode.values()).sort((a, b) => a.code.localeCompare(b.code)));
    });
    return () => { cancelled = true; };
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadDrivers();
  };

  const handleOpenCreate = () => {
    setModalMode('create');
    setCurrentDriver({ ...EMPTY_DRIVER });
    setFormError('');
    setMsg(null);
    setIsModalOpen(true);
  };

  const handleOpenEdit = (d: Driver) => {
    setModalMode('edit');
    setCurrentDriver({ ...d });
    setFormError('');
    setMsg(null);
    setIsModalOpen(true);
  };

  const handleSaveDriver = async (e: React.FormEvent) => {
    e.preventDefault();
    const missing = [
      !currentDriver.name?.trim() && 'Name',
      !currentDriver.employeeId?.trim() && 'Employee ID',
      !currentDriver.loginId?.trim() && 'Login ID',
      // An existing driver keeps their password unless a new one is typed
      modalMode === 'create' && !currentDriver.password?.trim() && 'Password',
      !currentDriver.designation && 'Designation',
      !currentDriver.depot && 'Depot',
    ].filter(Boolean);
    if (missing.length > 0) {
      setFormError(`Please fill in: ${missing.join(', ')}.`);
      return;
    }

    setIsProcessing(true);
    setFormError('');
    setMsg(null);
    try {
      if (modalMode === 'create') {
        const created = await createDriver(currentDriver);
        setMsg({ type: 'success', text: `Driver ${created.employeeId} (${created.name}) created successfully!` });
      } else {
        const identifier = currentDriver.employeeId || currentDriver.loginId!;
        const updated = await updateDriver(identifier, currentDriver);
        setMsg({ type: 'success', text: `Driver ${updated.employeeId} updated successfully!` });
      }
      setIsModalOpen(false);
      loadDrivers();
    } catch (err: any) {
      setFormError(err.message || 'Failed to save driver');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleUnlockDriver = async (driver: Driver) => {
    try {
      await updateDriver(driver.employeeId, {
        failedAttempts: 0,
        lockedUntil: null,
      });
      loadDrivers();
      setMsg({ type: 'success', text: `Driver ${driver.employeeId} account unlocked & security counters reset.` });
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to unlock driver.' });
    }
  };

  const handleDeleteConfirm = async () => {
    if (!driverToDelete) return;
    setIsProcessing(true);
    try {
      await deleteDriver(driverToDelete.employeeId);
      setDriverToDelete(null);
      loadDrivers();
      setMsg({ type: 'success', text: `Driver ${driverToDelete.employeeId} removed successfully.` });
    } catch (err: any) {
      setMsg({ type: 'error', text: err.message || 'Failed to delete driver.' });
    } finally {
      setIsProcessing(false);
    }
  };

  const depots = ['ALL', ...depotOptions.map(depot => depot.code)];

  // Senior / Executive SPV tick several depots; the first ticked one is the primary depot
  const multiDepot = isMultiDepotRole(currentDriver.designation);
  const selectedDepotCodes = parseAssignedDepots(currentDriver.depots || currentDriver.depot);
  const depotChoices = depotOptions.length > 0 ? depotOptions : [{ code: 'BL', name: 'BL', active: true }];
  const unlistedDepotCodes = (multiDepot ? selectedDepotCodes : parseAssignedDepots(currentDriver.depot))
    .filter(code => !depotChoices.some(depot => depot.code === code));
  const depotNameFor = (code: string) => depotOptions.find(depot => depot.code === code)?.name || code;

  const withDepots = (driver: Partial<Driver>, codes: string[]): Partial<Driver> => ({
    ...driver,
    depot: codes[0] || '',
    depotName: codes[0] ? depotNameFor(codes[0]) : '',
    depots: codes.join(','),
  });

  const handleDesignationChange = (designation: string) => {
    setCurrentDriver(prev => {
      const next = { ...prev, designation };
      if (isMultiDepotRole(designation)) {
        return { ...next, depots: prev.depots || prev.depot || '' };
      }
      // Back to a single-depot designation: only the primary depot is kept
      return { ...next, depots: '' };
    });
  };

  const toggleDriverDepot = (code: string) => {
    setCurrentDriver(prev => {
      const current = parseAssignedDepots(prev.depots || prev.depot);
      const next = current.includes(code) ? current.filter(c => c !== code) : [...current, code];
      return withDepots(prev, next);
    });
  };

  const activeCount = drivers.filter(d => d.status === 'A').length;
  const inactiveCount = drivers.filter(d => d.status === 'I').length;
  const lockedCount = drivers.filter(d => d.lockedUntil && new Date(d.lockedUntil).getTime() > Date.now()).length;

  return (
    <div className="space-y-6">
      {/* Top Banner & Quick Action */}
      <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm text-slate-800">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center space-x-2.5 text-blue-600 font-bold text-xs uppercase tracking-wider">
              <Users className="w-4 h-4" />
              <span>Fleet Operations Directory</span>
            </div>
            <h2 className="text-lg font-bold tracking-tight text-slate-900 mt-1">Driver Roster & Account Access Control</h2>
            <p className="text-xs text-slate-500">Manage salesman & driver profiles, credentials, passwords, and depot assignments.</p>
          </div>

          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            <button
              onClick={() => setShowLimits(true)}
              className="bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-xl flex items-center space-x-2 shadow-sm transition cursor-pointer"
              title="Set how many inspections each position may do per day"
            >
              <ClipboardCheck className="w-4 h-4 text-blue-600" />
              <span>Inspection Limits</span>
            </button>
            <button
              onClick={() => setShowRepair(true)}
              className="bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-xl flex items-center space-x-2 shadow-sm transition cursor-pointer"
              title="Find and fix wrong depot names, designations and dates in the driver data"
            >
              <Wrench className="w-4 h-4 text-amber-600" />
              <span>Check &amp; Fix Data</span>
            </button>
            <button
              onClick={handleExport}
              disabled={isExporting}
              className="bg-white hover:bg-slate-50 disabled:opacity-50 border border-slate-200 text-slate-700 font-bold text-xs px-4 py-2.5 rounded-xl flex items-center space-x-2 shadow-sm transition cursor-pointer"
              title="Download every driver account (all depots, active and inactive) as an Excel file"
            >
              <Download className="w-4 h-4 text-emerald-600" />
              <span>{isExporting ? 'Exporting...' : 'Export All (Excel)'}</span>
            </button>
            <button
              onClick={handleOpenCreate}
              className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-4 py-2.5 rounded-xl flex items-center space-x-2 shadow-sm shadow-blue-500/25 transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add New Driver</span>
            </button>
          </div>
        </div>

        {/* Quick KPI Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-6 pt-5 border-t border-slate-100">
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5">
            <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Total Drivers</div>
            <div className="text-xl font-bold font-mono text-slate-900 mt-0.5">{drivers.length}</div>
          </div>
          <div className="bg-emerald-50/50 border border-emerald-200/80 rounded-xl p-3.5">
            <div className="text-[11px] font-bold text-emerald-700 uppercase tracking-wider">Active Staff</div>
            <div className="text-xl font-bold font-mono text-emerald-700 mt-0.5">{activeCount}</div>
          </div>
          <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-3.5">
            <div className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Inactive / Resigned</div>
            <div className="text-xl font-bold font-mono text-slate-500 mt-0.5">{inactiveCount}</div>
          </div>
          <div className="bg-rose-50/50 border border-rose-200/80 rounded-xl p-3.5">
            <div className="text-[11px] font-bold text-rose-700 uppercase tracking-wider">Locked Accounts</div>
            <div className="text-xl font-bold font-mono text-rose-700 mt-0.5">{lockedCount}</div>
          </div>
        </div>
      </div>

      {msg && (
        <div className={`p-4 rounded-xl text-xs font-bold border flex items-center justify-between ${
          msg.type === 'success' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
        }`}>
          <span>{msg.text}</span>
          <button onClick={() => setMsg(null)}><X className="w-4 h-4" /></button>
        </div>
      )}

      {/* Filters & Search Header */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-3">
        <form onSubmit={handleSearchSubmit} className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search driver name, employee ID, designation..."
            className="w-full bg-slate-50 border border-slate-200 rounded-xl pl-9 pr-4 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </form>

        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <div className="flex items-center space-x-1.5">
            <span className="text-slate-500 font-bold text-[11px] uppercase">Depot:</span>
            <select
              value={selectedDepot}
              onChange={(e) => setSelectedDepot(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {depots.map(d => (
                <option key={d} value={d}>{d === 'ALL' ? 'All Depots' : `Depot ${d}`}</option>
              ))}
            </select>
          </div>

          <div className="flex items-center space-x-1.5">
            <span className="text-slate-500 font-bold text-[11px] uppercase">Status:</span>
            <select
              value={selectedStatus}
              onChange={(e) => setSelectedStatus(e.target.value)}
              className="bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              <option value="ALL">All Status</option>
              <option value="A">Active Only</option>
              <option value="I">Inactive Only</option>
            </select>
          </div>

          <button
            onClick={loadDrivers}
            className="p-2 bg-slate-100 hover:bg-slate-200 rounded-xl text-slate-600 transition cursor-pointer"
            title="Refresh list"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Drivers Roster Table */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden">
        {loading ? (
          <div className="py-16 text-center text-slate-400 space-y-2">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto text-blue-600" />
            <div className="text-xs">Loading driver database...</div>
          </div>
        ) : drivers.length === 0 ? (
          <div className="py-16 px-4 text-center max-w-md mx-auto space-y-3">
            <div className="w-12 h-12 rounded-2xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 mx-auto">
              <Users className="w-6 h-6" />
            </div>
            <div className="text-sm font-bold text-slate-800">Driver Directory is Empty (Zero Presets)</div>
            <p className="text-xs text-slate-500 leading-relaxed">
              No preset drivers are loaded into the database. Go to the "Bulk Upload & QR" tab to import your driver roster spreadsheet, or click below to register a driver manually.
            </p>
            <div className="flex items-center justify-center space-x-2 pt-1">
              <button
                type="button"
                onClick={handleOpenCreate}
                className="bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold px-4 py-2 rounded-xl flex items-center space-x-1.5 shadow-sm transition cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>Add First Driver</span>
              </button>
            </div>
          </div>
        ) : (
          <div>
            <div className="overflow-x-auto max-h-[560px] overflow-y-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead className="sticky top-0 z-10 bg-slate-100 shadow-xs">
                  <tr className="bg-slate-100 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[11px]">
                    <th className="py-3 px-4">Driver Profile</th>
                    <th className="py-3 px-4">Employee ID</th>
                    <th className="py-3 px-4">Login ID & PIN</th>
                    <th className="py-3 px-4">Depot & Role</th>
                    <th className="py-3 px-4">License Type</th>
                    <th className="py-3 px-4">Phone Contact</th>
                    <th className="py-3 px-4 text-center">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedDrivers.map((d) => {
                    const isLocked = d.lockedUntil && new Date(d.lockedUntil).getTime() > Date.now();
                    return (
                      <tr key={d.employeeId || d.loginId} className="hover:bg-slate-50/80 transition">
                        <td className="py-3.5 px-4">
                          <div className="flex items-center space-x-3">
                            <div className="w-9 h-9 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center font-bold text-blue-700 text-xs flex-shrink-0 shadow-sm">
                              {d.name.slice(0, 2).toUpperCase()}
                            </div>
                            <div>
                              <div className="font-bold text-slate-900 text-xs">{d.name}</div>
                              <div className="text-[11px] text-slate-400 font-medium">Joined {d.dateCreated}</div>
                            </div>
                          </div>
                        </td>

                        <td className="py-3.5 px-4 font-mono font-bold text-slate-800">
                          {d.employeeId}
                        </td>

                        <td className="py-3.5 px-4 font-mono">
                          <div className="text-blue-600 font-bold text-xs">{d.loginId}</div>
                          <div className="text-[10px] text-slate-400">Pass: {d.password || 'Default'}</div>
                        </td>

                        <td className="py-3.5 px-4">
                          <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">
                            {getDriverDepots(d).join(', ')} • {d.designation}
                          </span>
                        </td>

                        <td className="py-3.5 px-4 text-slate-600">
                          {d.licenseType || '—'}
                        </td>

                        <td className="py-3.5 px-4 font-mono text-slate-600">
                          {d.phone || '—'}
                        </td>

                        <td className="py-3.5 px-4 text-center">
                          {isLocked ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-bold bg-rose-100 text-rose-700 border border-rose-200">
                              <Lock className="w-3 h-3" /> Locked
                            </span>
                          ) : d.status === 'A' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
                              Active
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                              Inactive
                            </span>
                          )}
                        </td>

                        <td className="py-3.5 px-4 text-right">
                          <div className="flex items-center justify-end space-x-1.5">
                            {isLocked && (
                              <button
                                onClick={() => handleUnlockDriver(d)}
                                title="Unlock driver account"
                                className="p-1.5 bg-amber-50 hover:bg-amber-100 text-amber-700 rounded-lg border border-amber-200 transition cursor-pointer"
                              >
                                <Unlock className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              onClick={() => handleOpenEdit(d)}
                              title="Edit Driver Details"
                              className="p-1.5 bg-slate-100 hover:bg-blue-50 text-slate-600 hover:text-blue-600 rounded-lg transition cursor-pointer"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => setDriverToDelete(d)}
                              title="Delete Driver"
                              className="p-1.5 bg-slate-100 hover:bg-rose-50 text-slate-600 hover:text-rose-600 rounded-lg transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination Controls Footer Bar */}
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
              <div className="flex items-center gap-2">
                <span>Show</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setCurrentPage(1);
                  }}
                  className="bg-white border border-slate-300 rounded-lg px-2 py-1 text-xs font-semibold focus:outline-none"
                >
                  <option value={15}>15 per page</option>
                  <option value={25}>25 per page</option>
                  <option value={50}>50 per page</option>
                  <option value={100}>100 per page</option>
                </select>
                <span className="text-slate-400">|</span>
                <span>
                  Showing <strong>{(currentPage - 1) * pageSize + 1}</strong> to <strong>{Math.min(currentPage * pageSize, drivers.length)}</strong> of <strong>{drivers.length}</strong> drivers
                </span>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold disabled:opacity-40 hover:bg-slate-100 transition cursor-pointer"
                >
                  Previous
                </button>
                <span className="px-2.5 py-1 text-xs font-mono font-bold text-slate-700">
                  Page {currentPage} of {totalPages}
                </span>
                <button
                  type="button"
                  disabled={currentPage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  className="px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-bold disabled:opacity-40 hover:bg-slate-100 transition cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Add / Edit Driver Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-xl w-full p-6 sm:p-8 shadow-2xl border border-slate-200 space-y-6 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between pb-4 border-b border-slate-100">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold">
                  <UserCheck className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {modalMode === 'create' ? 'Add New Driver Profile' : `Edit Driver: ${currentDriver.employeeId}`}
                  </h3>
                  <p className="text-xs text-slate-500">Update credentials, depot routing and contact records.</p>
                </div>
              </div>
              <button
                onClick={() => setIsModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveDriver} className="space-y-4" autoComplete="off">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {/* Full Name */}
                <div className="space-y-1 sm:col-span-2">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Full Legal Name *
                  </label>
                  <input
                    type="text"
                    required
                    value={currentDriver.name || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, name: e.target.value })}
                    placeholder="e.g. MOHD KHAIRIL BIN ROSLI"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500 font-bold"
                  />
                </div>

                {/* Employee ID */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Employee ID *
                  </label>
                  <input
                    type="text"
                    required
                    value={currentDriver.employeeId || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, employeeId: e.target.value.toUpperCase() })}
                    placeholder="e.g. SF7620"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Login ID */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Driver Login ID *
                  </label>
                  <input
                    type="text"
                    required
                    value={currentDriver.loginId || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, loginId: e.target.value })}
                    placeholder="e.g. 7620"
                    autoComplete="off"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Password */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    {modalMode === 'create' ? 'Password / PIN *' : 'New Password / PIN'}
                  </label>
                  <input
                    type="text"
                    required={modalMode === 'create'}
                    value={currentDriver.password || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, password: e.target.value })}
                    placeholder={modalMode === 'create' ? 'e.g. 762001' : 'Leave blank to keep current'}
                    autoComplete="new-password"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Designation */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Designation / Role *
                  </label>
                  <select
                    required
                    data-testid="driver-designation"
                    value={currentDriver.designation || ''}
                    onChange={(e) => handleDesignationChange(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="" disabled>-- Select designation --</option>
                    {currentDriver.designation && !DESIGNATIONS.some(d => d.value === currentDriver.designation) && (
                      <option value={currentDriver.designation}>{currentDriver.designation}</option>
                    )}
                    {DESIGNATIONS.map(d => (
                      <option key={d.value} value={d.value}>{d.label}</option>
                    ))}
                  </select>
                </div>

                {/* Depot Branch: one depot, or several for Senior / Executive SPV */}
                {!multiDepot ? (
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                      Depot Branch *
                    </label>
                    <select
                      required
                      data-testid="driver-depot"
                      value={currentDriver.depot ? String(currentDriver.depot).toUpperCase() : ''}
                      onChange={(e) => {
                        const code = e.target.value;
                        setCurrentDriver(prev => ({ ...withDepots(prev, [code]), depots: '' }));
                      }}
                      className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-mono font-bold focus:outline-none focus:ring-2 focus:ring-blue-500"
                    >
                      <option value="" disabled>-- Select depot --</option>
                      {unlistedDepotCodes.map(code => (
                        <option key={code} value={code}>{code} (Not in Depot Master)</option>
                      ))}
                      {depotChoices.map(depot => (
                        <option key={depot.code} value={depot.code}>
                          {depot.code}{depot.name && depot.name.toUpperCase() !== depot.code ? ` — ${depot.name}` : ''}{depot.active === false ? ' (Inactive)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1 sm:col-span-2" data-testid="driver-multi-depot">
                    <div className="flex items-center justify-between">
                      <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                        Depot Branches * (select one or more)
                      </label>
                      <span className="text-[10px] text-slate-500 font-semibold">
                        {selectedDepotCodes.length} selected{selectedDepotCodes.length > 0 ? ` • primary ${selectedDepotCodes[0]}` : ''}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 max-h-44 overflow-y-auto rounded-xl border border-slate-300 bg-slate-50 p-2">
                      {[...unlistedDepotCodes.map(code => ({ code, name: 'Not in Depot Master' })), ...depotChoices].map(depot => (
                        <label
                          key={depot.code}
                          className="flex items-center gap-2 select-none rounded-md px-2 py-1.5 text-xs cursor-pointer hover:bg-white"
                        >
                          <input
                            type="checkbox"
                            value={depot.code}
                            checked={selectedDepotCodes.includes(depot.code)}
                            onChange={() => toggleDriverDepot(depot.code)}
                            className="w-4 h-4 text-blue-600 rounded focus:ring-blue-500"
                          />
                          <span className="font-mono font-bold text-slate-800">{depot.code}</span>
                          {depot.name && depot.name.toUpperCase() !== depot.code && (
                            <span className="truncate text-[10px] text-slate-500">{depot.name}</span>
                          )}
                        </label>
                      ))}
                    </div>
                  </div>
                )}

                {/* Contact Phone */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Contact Phone
                  </label>
                  <input
                    type="text"
                    value={currentDriver.phone || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, phone: e.target.value })}
                    placeholder="e.g. +60 12-345 6789"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* License Type */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    License Type
                  </label>
                  <input
                    type="text"
                    value={currentDriver.licenseType || ''}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, licenseType: e.target.value })}
                    placeholder="e.g. GDL Heavy / Class E"
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>

                {/* Active Status */}
                <div className="space-y-1">
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                    Account Status
                  </label>
                  <select
                    value={currentDriver.status || 'A'}
                    onChange={(e) => setCurrentDriver({ ...currentDriver, status: e.target.value as 'A' | 'I' })}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-3.5 py-2.5 text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="A">Active (Permitted to Inspect & Drive)</option>
                    <option value="I">Inactive / Suspended</option>
                  </select>
                </div>
              </div>

              {formError && (
                <div role="alert" className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-bold text-rose-800">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{formError}</span>
                </div>
              )}

              <div className="pt-4 flex items-center justify-end space-x-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isProcessing}
                  className="bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs px-5 py-2.5 rounded-xl shadow-md shadow-blue-500/25 transition cursor-pointer disabled:opacity-50"
                >
                  {isProcessing ? 'Saving...' : modalMode === 'create' ? 'Create Driver Profile' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Driver Confirmation Modal */}
      {showLimits && (
        <InspectionLimits
          onClose={() => setShowLimits(false)}
          onSaved={(message) => { setShowLimits(false); setMsg({ type: 'success', text: message }); }}
        />
      )}

      {showRepair && (
        <DriverDataRepair
          onClose={() => setShowRepair(false)}
          onDone={(text) => {
            setShowRepair(false);
            setMsg({ type: 'success', text });
            loadDrivers();
          }}
        />
      )}

      {driverToDelete && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="w-12 h-12 rounded-2xl bg-rose-50 border border-rose-100 flex items-center justify-center text-rose-600 mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <div className="text-center space-y-1">
              <h3 className="font-bold text-base text-slate-900">Delete Driver Profile?</h3>
              <p className="text-xs text-slate-500">
                Are you sure you want to remove <strong>{driverToDelete.employeeId} ({driverToDelete.name})</strong> from the fleet roster?
              </p>
            </div>
            <div className="flex items-center justify-center space-x-3 pt-2">
              <button
                onClick={() => setDriverToDelete(null)}
                className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteConfirm}
                disabled={isProcessing}
                className="bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold px-5 py-2 rounded-xl shadow-sm transition"
              >
                {isProcessing ? 'Deleting...' : 'Confirm Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
