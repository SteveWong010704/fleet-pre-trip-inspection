  import React, { useState, useEffect } from 'react';
  import { Vehicle, Driver, InspectionCheckItem, InspectionPhoto, InspectionRecord } from '../../types';
  import { submitInspection } from '../../lib/api';
  import { getCurrentGps } from '../../lib/cameraWatermark';
  import { SignInEnded, type PhotoUploads } from '../../lib/photoUploads';
  import { sendInspection } from '../../lib/sendInspection';
  import { fuelText, odometerHint, odometerText } from '../../lib/readings';
  import { knownPosition, mapLink, NO_POSITION, positionText, type Position } from '../../lib/position';
  import type { ResolvedChecklist } from '../../lib/checklistModel';
  import {
    Gauge,
    Fuel,
    HeartPulse,
    Send,
    AlertTriangle,
    ShieldCheck,
    RefreshCw,
    MapPin,
    Camera,
    ExternalLink,
    FileText,
    X,
    CheckCircle2,
    Shield,
  } from 'lucide-react';
  import confetti from 'canvas-confetti';

  interface DeclarationAndSubmitProps {
    vehicle: Vehicle;
    driver: Driver;
    items: InspectionCheckItem[];
    /** Cards and wording from the Checklist Manager */
    checklist: ResolvedChecklist;
    photos: InspectionPhoto[];
    /** Sends the photos while the driver goes on; the submit waits for the last ones */
    uploads: PhotoUploads;
    /** The same for every try, so a submit whose answer got lost is not stored twice */
    submissionId: string;
    onInspectionCompleted: (record: InspectionRecord) => void;
    onSignInEnded: () => void;
  }

  export const DeclarationAndSubmit: React.FC<DeclarationAndSubmitProps> = ({
    vehicle,
    driver,
    items,
    checklist,
    photos,
    uploads,
    submissionId,
    onInspectionCompleted,
    onSignInEnded,
  }) => {
    const texts = checklist.texts;
    const metaOf = (id: string) => checklist.items.find((i) => i.id === id);
    // Both start empty: a value nobody read from the meter must not look like one
    const [odometerInput, setOdometerInput] = useState<string>('');
    const [fuelLevel, setFuelLevel] = useState<number | null>(null);
    const odometer = odometerInput ? Number(odometerInput) : null;
    const hint = odometerHint(odometer, vehicle.currentOdometer);
    const [healthDeclaration, setHealthDeclaration] = useState<boolean>(true);
    const [showDeclarationModal, setShowDeclarationModal] = useState<boolean>(false);
    const [isSubmitting, setIsSubmitting] = useState<boolean>(false);
    const [progress, setProgress] = useState<string>('');
    const [submitError, setSubmitError] = useState<string>('');
    const [locationInfo, setLocationInfo] = useState<Position | null>(knownPosition(photos[0]?.gps) || null);

    useEffect(() => {
      if (!locationInfo) getCurrentGps().then(setLocationInfo);
    }, []);

    const failItems = items.filter(i => i.status === 'Fail');
    const hasDefects = failItems.length > 0;

    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      setSubmitError('');

      // ENFORCE: Mandatory Photos according to checkpoint requirements (Feeder: 15 photos on weekdays / 16 on Saturday, Sales truck: Mon-Fri 6 photos / Saturday 16 photos)
      for (const item of items) {
        const meta = metaOf(item.id);
        const required = meta?.requiredPhotos || 0;
        const count = photos.filter(p => p.itemId === item.id).length;
        if (count < required) {
          if (required > 1) {
            const names = (meta?.slots || []).map((s) => s.shortLabel || s.name).join(', ');
            setSubmitError(`Checkpoint #${item.code} (${item.title}) requires ${required} photos (${names}). Missing ${required - count} photo(s).`);
          } else {
            setSubmitError(`Missing photo for Checkpoint #${item.code} (${item.title})!`);
          }
          return;
        }
      }

      // ENFORCE: Dashboard Warning Checklist Ticks
      const dashboardItem = items.find(i => i.id === 'dashboard_warnings');
      if (dashboardItem && dashboardItem.status === 'Fail') {
        if (!dashboardItem.defectNote || !dashboardItem.defectNote.trim()) {
          setSubmitError('Dashboard cluster inspection confirmation: Defect remark is required for dashboard warnings.');
          return;
        }
      }

      if (!healthDeclaration) {
        setSubmitError('Driver health & fitness declaration must be confirmed prior to trip dispatch.');
        return;
      }

      if (odometer !== null && !(odometer > 0)) {
        setSubmitError('The odometer reading is not a valid number. Correct it, or leave it empty.');
        return;
      }

      // Check if any failed items have missing notes (If fail, must have remark)
      const missingNote = failItems.find(i => !i.defectNote || i.defectNote.trim() === '');
      if (missingNote) {
        setSubmitError(`Mandatory remark missing: Checkpoint #${missingNote.code} (${missingNote.title}) is marked FAIL. Please write a defect remark.`);
        return;
      }

      setIsSubmitting(true);
      try {
        const overallResult: 'Pass' | 'Fail' = hasDefects ? 'Fail' : 'Pass';
        const defectSummary = hasDefects
          ? failItems.map(f => `${f.title}: ${f.defectNote}`).join('; ')
          : undefined;

        const finalizedItems = items.map((it) => {
          let updated = { ...it };
          if (it.id === 'dashboard_warnings' && !it.dashboardChecks) {
            updated.dashboardChecks = {
              engineLightOff: true,
              doubleSignalOk: true,
              batteryLightOff: true,
              oilLightOff: true,
            };
          }
          if (!it.systemChecks || Object.keys(it.systemChecks).length === 0) {
            const defaults: Record<string, boolean> = Object.fromEntries(
              (metaOf(it.id)?.subChecks || []).map((c) => [c.key, true])
            );
            if (Object.keys(defaults).length > 0) {
              updated.systemChecks = defaults;
            }
          }
          return updated;
        });

        const record = await sendInspection(photos, uploads, (named) => submitInspection({
          driverId: driver.employeeId || driver.loginId,
          driverName: driver.name,
          driverDesignation: driver.designation,
          driverDepot: driver.depot,
          vehicleNo: vehicle.vehicleNo,
          vehicleBrand: vehicle.brand,
          vehicleModel: vehicle.model,
          vehicleBranch: vehicle.branch,
          route: vehicle.area || vehicle.assignedRoute || (vehicle as any).route || `${vehicle.branch || 'BL'}01`,
          truckCategory: vehicle.truckCategory || (vehicle.model?.toLowerCase().includes('feeder') ? 'Feeder' : 'Small Truck'),
          odometer,
          fuelLevel,
          healthDeclaration,
          overallResult,
          items: finalizedItems,
          checklistVersion: checklist.version,
          defectCount: failItems.length,
          defectSummary,
          photos: named,
          submissionId,
          ...(locationInfo ? { gpsLocation: locationInfo } : {}),
        }), setProgress);

        if (overallResult === 'Pass') {
          confetti({
            particleCount: 80,
            spread: 70,
            origin: { y: 0.6 },
          });
        }

        onInspectionCompleted(record);
      } catch (err: any) {
        if (err instanceof SignInEnded) return onSignInEnded();
        // The browser's own words for "no connection" mean nothing to a driver
        const offline = err instanceof TypeError || err?.name === 'AbortError';
        setSubmitError(offline
          ? 'No connection. Your inspection and photos are kept on this phone. Move to a place with a better signal and tap Submit again.'
          : err?.message || 'The inspection could not be saved. Please tap Submit again.');
      } finally {
        setIsSubmitting(false);
        setProgress('');
      }
    };

    const mapUrl = mapLink(locationInfo);
    const sentPhotos = photos.filter((p) => p.uploadId).length;

    return (
      <div className="max-w-4xl mx-auto space-y-6">
        <form onSubmit={handleSubmit} className="space-y-6">
          {/* Verified Location & Mandatory Photos Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm text-slate-800 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center space-x-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 shadow-sm flex-shrink-0">
                  <MapPin className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="font-bold text-base text-slate-900">Inspection Location & Photos</h3>
                  <p className="text-xs text-slate-500">Where the phone is, and the stamped photos</p>
                </div>
              </div>

              {mapUrl && (
                <a
                  href={mapUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-bold text-blue-600 hover:text-blue-800 flex items-center gap-1 bg-blue-50 hover:bg-blue-100/80 px-3 py-1.5 rounded-lg transition self-start sm:self-auto"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Open on Google Maps</span>
                </a>
              )}
            </div>

            {/* Location details */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-xl space-y-1 text-xs">
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-700 flex-shrink-0">Device GPS:</span>
                <span className={`font-mono ${locationInfo ? 'font-extrabold text-blue-700' : 'text-slate-500'}`}>
                  {positionText(locationInfo) || NO_POSITION}
                  {locationInfo?.accuracy ? ` (±${locationInfo.accuracy}m)` : ''}
                </span>
              </div>
            </div>

            {/* Photo Gallery */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                  <Camera className="w-4 h-4 text-blue-600" />
                  <span>Mandatory Inspection Photos ({photos.length})</span>
                </span>
                <span
                  data-testid="photos-sent"
                  className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${
                    sentPhotos === photos.length
                      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                      : 'text-amber-700 bg-amber-50 border-amber-200'
                  }`}
                >
                  {sentPhotos === photos.length ? '✓ All sent' : `${sentPhotos} of ${photos.length} sent`}
                </span>
              </div>

              {photos.length === 0 ? (
                <div className="p-4 bg-amber-50 border border-amber-300 rounded-xl text-amber-900 text-xs font-semibold flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                  <span>No photos recorded! Please go back to step 3 and capture at least 1 mandatory vehicle photo.</span>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                  {photos.map((p, idx) => (
                    <div key={idx} className="bg-slate-50 border border-slate-200 rounded-xl p-2 space-y-1 shadow-xs">
                      <div className="rounded-lg overflow-hidden aspect-4/3 bg-slate-900">
                        <img src={p.url} alt={p.caption} className="w-full h-full object-cover" />
                      </div>
                      <div className="text-[10px] text-slate-700 font-bold truncate">{p.itemTitle}</div>
                      <div className="text-[9px] text-slate-500 truncate">{p.caption}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Meter Log Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm text-slate-800">
            <div className="flex items-center space-x-3 mb-5">
              <div className="w-10 h-10 rounded-xl bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 shadow-sm">
                <Gauge className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">Vehicle Meter Log & Energy Status</h3>
                <p className="text-xs text-slate-500">Odometer reading and fuel/energy level verification</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Odometer Input */}
              <div className="space-y-2">
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider">
                  Current Odometer Reading (KM)
                </label>
                <div className="relative">
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="Type the number on the meter"
                    value={odometerInput}
                    onChange={(e) => setOdometerInput(e.target.value.replace(/\D/g, '').slice(0, 7))}
                    className="w-full bg-slate-50 border border-slate-300 rounded-xl px-4 py-2.5 text-base font-mono font-bold text-blue-600 placeholder:text-xs placeholder:font-sans placeholder:font-normal placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500 shadow-sm"
                  />
                  <span className="absolute right-4 top-3 text-xs text-slate-400 font-mono font-bold">KM</span>
                </div>
                <div className="text-[11px] text-slate-500">
                  Last recorded: <span className="font-mono text-slate-700 font-semibold">{odometerText(vehicle.currentOdometer)}</span>
                </div>
                {hint && <div className="text-[11px] font-semibold text-amber-700">{hint}</div>}
              </div>

              {/* Fuel Slider */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-bold text-slate-700 uppercase tracking-wider">
                  <span className="flex items-center gap-1.5">
                    <Fuel className="w-4 h-4 text-blue-600" />
                    Fuel Level
                  </span>
                  <span className={fuelLevel === null ? 'text-slate-400 font-semibold normal-case' : 'text-blue-600 font-mono font-bold text-sm'}>{fuelText(fuelLevel)}</span>
                </div>
                <input
                  type="range"
                  min="0"
                  max="100"
                  aria-label="Fuel level"
                  value={fuelLevel ?? 0}
                  onChange={(e) => setFuelLevel(Number(e.target.value))}
                  className="w-full h-2.5 bg-slate-100 rounded-lg appearance-none cursor-pointer accent-blue-600 border border-slate-200"
                />
                <div className="flex justify-between text-[10px] text-slate-400 font-mono font-medium">
                  <span>0% Empty</span>
                  <span>50% Half</span>
                  <span>100% Full Tank</span>
                </div>
              </div>
            </div>
          </div>

          {/* Driver Declaration Card */}
          <div className="bg-white border border-slate-200 rounded-2xl p-6 shadow-sm text-slate-800 space-y-4">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-100 flex items-center justify-center text-emerald-600 shadow-sm">
                <HeartPulse className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-bold text-base text-slate-900">{texts.declarationTitle}</h3>
                <p className="text-xs text-slate-500">{texts.declarationSubtitle}</p>
              </div>
            </div>

            <div className="p-4 bg-slate-50 rounded-xl border border-slate-200 space-y-3">
              <label className="flex items-start space-x-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={healthDeclaration}
                  onChange={(e) => setHealthDeclaration(e.target.checked)}
                  className="w-5 h-5 mt-0.5 text-blue-600 rounded border-slate-300 bg-white focus:ring-blue-500 cursor-pointer accent-blue-600"
                />
                <div className="text-xs text-slate-600 leading-relaxed">
                  <strong className="text-slate-900 block font-bold mb-1">
                    {texts.declarationHeading}
                  </strong>
                  {texts.declarationStatement}
                </div>
              </label>

              {/* Hyperlink to Declaration Checklist */}
              <div className="pt-2 border-t border-slate-200 flex items-center justify-between flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowDeclarationModal(true)}
                  className="text-xs text-blue-600 hover:text-blue-800 font-semibold underline underline-offset-2 flex items-center gap-1.5 transition cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-blue-600" />
                  <span>{texts.declarationLinkLabel}</span>
                  <ExternalLink className="w-3 h-3 text-blue-500" />
                </button>
                <span className="text-[11px] text-slate-400 font-mono">Mandatory Driver Standards</span>
              </div>
            </div>
          </div>

          {/* Warning or Ready Summary Banner */}
          {hasDefects ? (
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 flex items-start space-x-3 shadow-sm">
              <AlertTriangle className="w-5 h-5 flex-shrink-0 text-rose-600 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <strong className="font-bold text-rose-900 block">
                  SAFETY WARNING: {failItems.length} DEFECT(S) DETECTED
                </strong>
                Submitting this inspection will mark vehicle <span className="font-mono font-bold text-slate-900">{vehicle.vehicleNo}</span> as <strong>GROUNDED</strong> and notify fleet maintenance.
              </div>
            </div>
          ) : (
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-800 flex items-start space-x-3 shadow-sm">
              <ShieldCheck className="w-5 h-5 flex-shrink-0 text-emerald-600 mt-0.5" />
              <div className="text-xs leading-relaxed">
                <strong className="font-bold text-emerald-900 block">
                  {texts.passBannerTitle.replace(/\{points\}/g, String(items.length))}
                </strong>
                {texts.passBannerText}
              </div>
            </div>
          )}

          {submitError && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold">
              {submitError}
            </div>
          )}

          {/* Submit Actions */}
          <div className="flex items-center justify-end space-x-4 pt-2">
            <button
              type="submit"
              disabled={isSubmitting}
              className={`w-full sm:w-auto font-bold px-8 py-3.5 rounded-xl text-xs flex items-center justify-center space-x-2 transition shadow-sm cursor-pointer disabled:opacity-50 ${
                hasDefects
                  ? 'bg-rose-600 hover:bg-rose-700 text-white shadow-rose-600/25'
                  : 'bg-blue-600 hover:bg-blue-700 text-white shadow-blue-500/25'
              }`}
            >
              {isSubmitting ? (
                <>
                  <RefreshCw className="w-4 h-4 animate-spin" />
                  <span>{progress || 'Saving the inspection...'}</span>
                </>
              ) : (
                <>
                  <Send className="w-4 h-4" />
                  <span>{hasDefects ? 'Report Defect & Ground Vehicle' : 'Submit Inspection & Issue Road Pass'}</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Statutory Declaration Checklist Modal */}
        {showDeclarationModal && (
          <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 animate-in fade-in">
            <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[90vh]">
              {/* Header */}
              <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/80">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-blue-100 text-blue-700 flex items-center justify-center shadow-xs">
                    <Shield className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900">{texts.rulesTitle}</h3>
                    <p className="text-xs text-slate-500">{texts.rulesSubtitle}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowDeclarationModal(false)}
                  className="p-2 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 transition cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Checklist Items */}
              <div className="p-5 overflow-y-auto space-y-3 text-xs text-slate-700">
                <div className="p-3 rounded-xl bg-blue-50 border border-blue-100 text-blue-900 leading-relaxed font-medium">
                  {texts.rulesIntro}
                </div>

                <div className="space-y-2.5">
                  {texts.rules.map((rule, i) => (
                    <div key={i} className="p-3 rounded-xl border border-slate-200 bg-white flex items-start gap-3">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-slate-900 block">{rule.title}</span>
                        <p className="text-slate-600 mt-0.5">{rule.text}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Footer */}
              <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-3">
                <span className="text-[11px] text-slate-500 font-mono">Statutory Driver Compliance</span>
                <button
                  type="button"
                  onClick={() => {
                    setHealthDeclaration(true);
                    setShowDeclarationModal(false);
                  }}
                  className="px-5 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs transition cursor-pointer shadow-xs"
                >
                  Acknowledge & Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  };
