import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Pause,
  Play,
  RefreshCw,
  Search,
  Terminal,
} from 'lucide-react';
import { formatOpsDate, opsNocService } from '@/services/opsNocService';

const DEFAULT_SOURCES = [
  { id: 'sadi-core-api', label: 'Núcleo API (sadi-core-api)', node: 'VPS' },
  { id: 'sadi-openvox-bridge', label: 'Puente OpenVox / SMS / Correo', node: 'VPS' },
  { id: 'asterisk-vps', label: 'Asterisk 20 WebRTC (VPS)', node: 'VPS' },
  { id: 'issabel-asterisk', label: 'Asterisk 11 / SIP (Issabel PBX)', node: 'Issabel' },
  { id: 'nginx-error', label: 'Nginx Errores HTTP/WSS', node: 'VPS' },
  { id: 'nginx-access', label: 'Nginx Accesos Recientes', node: 'VPS' },
  { id: 'postgresql', label: 'PostgreSQL 17 Motor BD', node: 'VPS' },
];

function classifyLineColor(line) {
  if (/(error|err|fatal|critical|exception|failed|unreachable|refused|timeout|denied|500|502|503|401|403)/i.test(line)) {
    return 'text-rose-300 bg-rose-950/25';
  }
  if (/(warn|warning|retry|cooldown|blocked|degraded|slow|unavail)/i.test(line)) {
    return 'text-amber-300 bg-amber-950/15';
  }
  if (/(200 OK|active|listening|escuchando|successfully|sent|Avail)/i.test(line)) {
    return 'text-emerald-300';
  }
  return 'text-slate-300';
}

export default function OpsLogsPanel({ notify }) {
  const [source, setSource] = useState('sadi-core-api');
  const [linesCount, setLinesCount] = useState(250);
  const [level, setLevel] = useState('all');
  const [search, setSearch] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [loading, setLoading] = useState(false);
  const [logData, setLogData] = useState(null);
  const [copied, setCopied] = useState(false);
  const viewportRef = useRef(null);

  const fetchLogs = async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await opsNocService.getLogs({ source, lines: linesCount, level, search });
      setLogData(res);
      setTimeout(() => {
        if (viewportRef.current) {
          viewportRef.current.scrollTop = viewportRef.current.scrollHeight;
        }
      }, 40);
    } catch (err) {
      if (!silent) notify('error', err?.message || 'Error consultando logs');
    } finally {
      if (!silent) setLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source, linesCount, level]);

  useEffect(() => {
    if (!autoRefresh) return undefined;
    const id = setInterval(() => fetchLogs(true), 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh, source, linesCount, level, search]);

  const handleCopy = async () => {
    const content = (logData?.lines || []).join('\n');
    if (!content) return;
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      notify('error', 'No se pudo copiar al portapapeles');
    }
  };

  const handleDownload = () => {
    const content = (logData?.lines || []).join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sadi-noc-${source}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  const sources = logData?.availableSources || DEFAULT_SOURCES;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-slate-700/80 bg-slate-900/90 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Terminal className="h-5 w-5 text-cyan-400" />
              Visor Centralizado de Logs (VPS + Asterisk + Issabel PBX + Nginx + PostgreSQL)
            </h2>
            <p className="mt-0.5 text-xs text-slate-400">
              Inspecciona errores en vivo, filtra por teléfono/SIP/código HTTP y descarga trazas de soporte.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                autoRefresh
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              {autoRefresh ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {autoRefresh ? 'En vivo (5s)' : 'Auto-refrescar'}
            </button>
            <button
              type="button"
              onClick={() => fetchLogs(false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-60"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Consultar
            </button>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copiado' : 'Copiar'}
            </button>
            <button
              type="button"
              onClick={handleDownload}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
            >
              <Download className="h-3.5 w-3.5" />
              Descargar .log
            </button>
          </div>
        </div>

        {/* Selector de fuentes */}
        <div className="mt-4 flex flex-wrap gap-1.5">
          {sources.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSource(s.id)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                source === s.id
                  ? 'border-cyan-400 bg-cyan-500/20 text-cyan-200'
                  : 'border-slate-700/80 bg-slate-950/60 text-slate-400 hover:border-slate-600 hover:text-slate-200'
              }`}
            >
              {s.label}
              <span className="ml-1.5 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-slate-400">
                {s.node}
              </span>
            </button>
          ))}
        </div>

        {/* Filtros */}
        <div className="mt-3 grid grid-cols-1 gap-2.5 md:grid-cols-12">
          <div className="relative md:col-span-6">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && fetchLogs(false)}
              placeholder="Filtrar por texto, IP, celular, código SIP (403, 502, UNREACHABLE)..."
              className="w-full rounded-lg border border-slate-700 bg-slate-950 py-2 pl-9 pr-3 text-xs text-slate-100 placeholder:text-slate-500 focus:border-cyan-500 focus:outline-none"
            />
          </div>
          <select
            value={level}
            onChange={(e) => setLevel(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none md:col-span-3"
          >
            <option value="all">Todos los niveles</option>
            <option value="error">Solo Errores / Críticos</option>
            <option value="warn">Advertencias + Errores</option>
          </select>
          <select
            value={linesCount}
            onChange={(e) => setLinesCount(Number(e.target.value))}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100 focus:border-cyan-500 focus:outline-none md:col-span-3"
          >
            <option value={100}>Últimas 100 líneas</option>
            <option value={250}>Últimas 250 líneas</option>
            <option value={500}>Últimas 500 líneas</option>
            <option value={1000}>Últimas 1000 líneas</option>
          </select>
        </div>

        {/* Barra de conteo */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-3 py-2 font-mono text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-4">
            <span>Leídas: <strong className="text-slate-200">{logData?.totalLines ?? 0}</strong></span>
            <span>Mostradas: <strong className="text-cyan-300">{logData?.matchedLines ?? 0}</strong></span>
            <span>Errores: <strong className="text-rose-400">{logData?.errorCount ?? 0}</strong></span>
            <span>Warnings: <strong className="text-amber-400">{logData?.warnCount ?? 0}</strong></span>
          </div>
          <span>Actualizado: {formatOpsDate(logData?.fetchedAt)}</span>
        </div>
      </div>

      {/* Consola */}
      <div
        ref={viewportRef}
        className="h-[520px] overflow-auto rounded-xl border border-slate-700/90 bg-[#040810] p-3 font-mono text-[11px] leading-5 shadow-inner"
      >
        {logData?.error ? (
          <div className="rounded-lg border border-rose-500/40 bg-rose-950/25 p-3 text-rose-300">
            Error leyendo origen ({source}): {logData.error}
          </div>
        ) : (logData?.lines || []).length === 0 ? (
          <div className="py-12 text-center text-slate-500">
            Sin líneas coincidentes para los filtros actuales.
          </div>
        ) : (
          (logData?.lines || []).map((line, idx) => (
            <div
              key={idx}
              className={`whitespace-pre-wrap break-all rounded px-1.5 py-0.5 ${classifyLineColor(line)}`}
            >
              <span className="mr-3 select-none text-slate-600">{String(idx + 1).padStart(4, ' ')}</span>
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
