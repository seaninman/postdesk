import { DateTime } from 'luxon'

// Both the owner UI and next-free-slot use ISO weekdays, Monday = 1.
// Existing single-list schedules apply every day without an eager migration.
export function readSlots(raw) {
  const list = JSON.parse(raw)
  if (Array.isArray(list[0])) return { slots: [...new Set(list.flat())].sort(), weeklySlots: list }
  return { slots: list, weeklySlots: Array.from({ length: 7 }, () => list) }
}

export function writeSlots(slots, weeklySlots) {
  const daily = weeklySlots === undefined
  const week = daily ? [slots] : weeklySlots
  if (
    (!daily && slots !== undefined) ||
    !Array.isArray(week) ||
    week.length !== (daily ? 1 : 7) ||
    !week.every(
      (day) =>
        Array.isArray(day) &&
        day.length <= 12 &&
        day.every((t) => typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t)),
    ) ||
    !week.some((day) => day.length)
  )
    throw Object.assign(new Error('Choose at least one posting time and up to 12 times per day.'), {
      status: 422,
    })
  const days = week.map((day) => [...new Set(day)].sort())
  return JSON.stringify(days.every((day) => day.join() === days[0].join()) ? days[0] : days)
}

export const localFormat = "yyyy-MM-dd'T'HH:mm"
export function localMinute(value, zone) {
  const dt = DateTime.fromISO(value, { zone })
  return dt.isValid && dt.toFormat(localFormat) === value && dt.getPossibleOffsets().length === 1
    ? dt
    : null
}

export function* postingTimes(weeklySlots, start, days) {
  for (let i = 0; i < days; i++) {
    const day = start.plus({ days: i })
    for (const time of weeklySlots[day.weekday - 1]) {
      const dt = localMinute(day.toISODate() + 'T' + time, start.zoneName)
      if (dt && dt > start) yield dt
    }
  }
}

export function reservations(drafts, ids) {
  const occupied = new Set()
  for (const d of drafts) {
    const time = ['scheduled', 'waiting'].includes(d.status)
      ? d.scheduledAt
      : d.status === 'draft' && d.planAt
    if (time && d.targets.some((t) => ids.includes(t.accountId))) {
      // Block all candidate slots closer than one minute to this reservation.
      const minute = Date.parse(time) / 60000
      occupied.add(Math.floor(minute))
      occupied.add(Math.ceil(minute))
    }
  }
  return (dt) => occupied.has(dt.toMillis() / 60000)
}
