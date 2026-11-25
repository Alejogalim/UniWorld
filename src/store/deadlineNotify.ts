import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { getDb } from '@/db/client';
import { getSetting, setSetting } from '@/store/settings';
import { daysUntil } from '@/ui/screens/myUnis/deadline';

/** Statuses still moving toward a decision; decided ones (admitted/waitlisted/rejected) are not reminded. */
const NOTIFY_STATUSES = ['considering', 'preparing', 'applied', 'waiting'] as const;

/** Remind exactly this many days before a deadline. */
const NOTIFY_DAYS = [7, 1];

/** Settings key holding the last sweep marker, so a sweep runs at most once per day. */
const STATE_KEY = 'deadline_notify_state';

interface NotifyState {
  /** Local date of the last sweep, YYYY-MM-DD. */
  date: string;
  /** tracked_uni ids already notified for that date. */
  sent: number[];
}

interface TrackedDeadlineRow {
  id: number;
  name: string;
  program_name: string;
  deadline: string;
}

const localDate = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * One sweep per day: notifies at exactly 7 and 1 days out, never twice for the same uni+day.
 * Silent by design — every failure (permission refused, database error) is logged, never thrown,
 * because this runs unattended at app start.
 */
export async function sweepDeadlines(uiLang: string, today: Date = new Date()): Promise<void> {
  try {
    const date = localDate(today);
    const raw = await getSetting(STATE_KEY);
    let state: NotifyState = raw ? (JSON.parse(raw) as NotifyState) : { date, sent: [] };
    // A marker from an earlier day means that day's reminders went out; start fresh.
    if (state.date !== date) state = { date, sent: [] };

    const db = await getDb();
    const placeholders = NOTIFY_STATUSES.map((_, i) => `$${i + 1}`).join(', ');
    const rows = await db.select<TrackedDeadlineRow[]>(
      `SELECT id, name, program_name, deadline FROM tracked_uni
       WHERE deadline IS NOT NULL AND status IN (${placeholders})`,
      [...NOTIFY_STATUSES],
    );

    const sent = new Set(state.sent);
    let granted = await isPermissionGranted();
    let notified = false;
    for (const row of rows) {
      if (!row.deadline || sent.has(row.id)) continue;
      const days = daysUntil(row.deadline, today);
      if (!NOTIFY_DAYS.includes(days)) continue;
      // Ask for permission on the first notification we would actually send.
      if (!granted) {
        granted = (await requestPermission()) === 'granted';
        if (!granted) break;
      }
      sendNotification(
        uiLang === 'es'
          ? `${row.name}: ${days === 1 ? 'queda 1 día' : `quedan ${days} días`} — ${row.program_name}`
          : uiLang === 'vi'
            ? `${row.name}: còn ${days} ngày — ${row.program_name}`
            : `${row.name}: ${days === 1 ? '1 day left' : `${days} days left`} — ${row.program_name}`,
      );
      sent.add(row.id);
      notified = true;
    }

    if (notified) await setSetting(STATE_KEY, JSON.stringify({ date, sent: [...sent] }));
    else if (state.sent.length === 0 && rows.length > 0) {
      // First sweep with nothing due: still mark the day, so later restarts today never re-run.
      await setSetting(STATE_KEY, JSON.stringify({ date, sent: [] }));
    }
  } catch (err) {
    console.warn('Deadline notification sweep failed:', err);
  }
}
