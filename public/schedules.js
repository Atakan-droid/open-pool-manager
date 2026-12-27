// Pure schedule logic, shared by the page and the tests.
import { projectId } from './projects.js';

export const DAYS = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];

const pad = (n) => String(n).padStart(2, '0');

/** Turns the form's fields into an OpenCode trigger, or says what is missing. */
export function buildTrigger({ kind, at, time, day, every, unit, cron }, tz) {
  if (kind === 'at') return at ? { trigger: { type: 'at', at, tz } } : { error: 'Tarih ve saat seçin' };
  if (kind === 'every') {
    const n = Number(every);
    if (!Number.isInteger(n) || n < 1) return { error: 'Aralık en az 1 olmalı' };
    return { trigger: { type: 'every', every: `${n} ${unit}`, tz } };
  }
  if (kind === 'cron') return cron?.trim() ? { trigger: { type: 'cron', cron: cron.trim(), tz } } : { error: 'Cron ifadesi yazın' };
  const [hour, minute] = (time || '').split(':').map(Number);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return { error: 'Saat seçin' };
  const days = { daily: '*', weekdays: '1-5', weekly: String(day) }[kind];
  return { trigger: { type: 'cron', cron: `${minute} ${hour} * * ${days}`, tz } };
}

const UNITS = { minute: ['Dakikada', 'dakikada'], hour: ['Saatte', 'saatte'], day: ['Günde', 'günde'] };

export function describeTrigger(trigger) {
  if (trigger.type === 'at') return 'Bir kez';
  if (trigger.type === 'every') {
    const [, n, unit] = trigger.every.match(/^(\d+) (minute|hour|day)s?$/) || [];
    if (!n) return `Aralık: ${trigger.every}`;
    return n === '1' ? `${UNITS[unit][0]} bir` : `${n} ${UNITS[unit][1]} bir`;
  }
  if (trigger.type === 'event') return `Olay: ${trigger.server}`;
  const [, minute, hour, days] = trigger.cron.match(/^(\d+) (\d+) \* \* (\*|1-5|[0-6])$/) || [];
  if (!days) return `Cron: ${trigger.cron}`;
  const name = days === '*' ? 'Her gün' : days === '1-5' ? 'Hafta içi' : `Her ${DAYS[days]}`;
  return `${name} ${pad(hour)}:${pad(minute)}`;
}

/** The project a schedule belongs to: that of its session, or else the closest one that holds its folder. */
export function projectOfSchedule(projects, schedule) {
  const path = projectId(schedule.cwd);
  return projects.find((p) => p.sessions.some((s) => s.id === schedule.sessionID))
    || projects.filter((p) => path === p.id || path.startsWith(p.id + '\\')).sort((a, b) => b.id.length - a.id.length)[0]
    || null;
}
