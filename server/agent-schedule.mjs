import { z } from 'zod'
import { check, digest, random } from './core.mjs'

// A draft grant alone never exposes the recurring schedule. Existing writers
// and newly added destinations start without schedule access.
export const scheduleTables = `
  CREATE TABLE IF NOT EXISTS agentSchedules(
    agent INTEGER NOT NULL,
    account INTEGER NOT NULL,
    generation TEXT NOT NULL,
    PRIMARY KEY(agent,account)
  );`

export function schedulePermissions(store, id) {
  const ids = store.all('SELECT account FROM agentSchedules WHERE agent=? ORDER BY account', id)
  return ids.length ? { scheduleAccounts: ids.map((r) => r.account) } : {}
}

export function clearSchedule(store, id, accountId = null) {
  store.run(
    'DELETE FROM agentSchedules WHERE agent=? AND (? IS NULL OR account=?)',
    id,
    accountId,
    accountId,
  )
}

const id = z.number().int().positive()
const permission = z.strictObject({
  id,
  accountId: id,
  enabled: z.boolean(),
  confirm: z.literal(true),
})

export function setScheduleAccess(store, body) {
  check(permission.safeParse(body).success, 'Confirm the posting time permission change.')
  const { id, accountId, enabled } = body
  return store.tx(() => {
    const writer = store.agents().find((a) => a.id === id)
    check(writer?.accountIds.includes(accountId), 'Account outside agent scope', 403)
    store.account(accountId)
    const allowed = !!writer.scheduleAccounts?.includes(accountId)
    check(allowed !== enabled, 'Access changed. Refresh the agent settings.', 409)
    if (enabled) store.run('INSERT INTO agentSchedules VALUES (?,?,?)', id, accountId, random())
    else clearSchedule(store, id, accountId)
    return { enabled }
  })
}

const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
export const updateScheduleSchema = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  weekly_slots: z.array(z.array(clock).max(12)).length(7),
})
const nextSlotSchema = z.strictObject({ version: id })

// Re-read the grant inside the operation. A revoked/reissued grant invalidates
// prior schedule revisions even if its account and weekly pattern are unchanged.
function grant(store, agent, accountId) {
  check(
    Number.isSafeInteger(accountId) && agent.accountIds.includes(accountId),
    'Account unavailable for this grant.',
    403,
  )
  const row = store.get(
    `SELECT s.generation FROM agentSchedules s JOIN agents a ON s.agent=a.id
    WHERE s.agent=? AND s.account=? AND a.revoked=0
    AND EXISTS(SELECT 1 FROM json_each(a.accountIds) WHERE value=s.account)`,
    agent.id,
    accountId,
  )
  check(row, 'Posting time access is off for this writer and account.', 403)
  return row.generation
}

function read(store, agent, accountId) {
  const generation = grant(store, agent, accountId)
  const { weeklySlots } = store.account(accountId)
  return {
    social_set_id: accountId,
    timezone: store.zone,
    weekly_slots: weeklySlots,
    revision: digest(JSON.stringify([generation, accountId, store.zone, weeklySlots])),
  }
}

export function agentSchedule(store, agent, url, method, body) {
  const match =
    /^\/v2\/social-sets\/([1-9]\d*)\/(?:queue\/schedule|drafts\/([1-9]\d*)\/next-slot)\/?$/.exec(
      url.pathname,
    )
  if (!match) return
  const accountId = Number(match[1])
  if (!match[2]) {
    if (method === 'GET') return read(store, agent, accountId)
    check(method === 'PUT', 'Use GET or PUT for weekly posting times.', 405)
    return store.tx(() => {
      const current = read(store, agent, accountId)
      check(
        updateScheduleSchema.safeParse(body).success,
        'Provide the current revision and seven arrays of posting times.',
      )
      check(current.revision === body.revision, 'Posting times changed. Read the schedule again.', 409)
      store.slots(accountId, undefined, body.weekly_slots)
      return read(store, agent, accountId)
    })
  }
  check(method === 'POST', 'Use POST to propose a time.', 405)
  const draftId = Number(match[2])
  check(
    Number.isSafeInteger(draftId) && nextSlotSchema.safeParse(body).success,
    'Use the current draft version.',
  )
  return store.tx(() => {
    grant(store, agent, accountId)
    const draft = store.current(draftId, body.version, ['draft'], agent)
    const ids = draft.targets.map((t) => t.accountId)
    check(ids[0] === accountId, 'Use the first destination of your draft.', 404)
    for (const id of ids.slice(1)) grant(store, agent, id)
    check(!draft.planAt, 'A time is already proposed. Clear plan_at first to choose another.', 409)
    check(
      !store.get('SELECT 1 FROM draftSuggestions WHERE draft=? AND version=?', draftId, draft.version),
      'Finish the pending revision request before proposing a posting time.',
      409,
    )
    const at = store.nextSlot(ids)
    check(at, 'No free slot in the next 90 days.', 409)
    // Change only the proposed time, never a status, publication or content.
    // This also works when the owner added attachments to the writer's draft.
    check(
      store.run(
        "UPDATE drafts SET data=json_set(data,'$.planAt',?),version=version+1,updatedAt=? WHERE id=? AND version=? AND status='draft' AND agent=?",
        at,
        new Date().toISOString(),
        draftId,
        draft.version,
        agent.id,
      ).changes,
      'Draft changed. Read it again.',
      409,
    )
    const updated = store.draft(draftId, agent)
    store.event(updated, 'proposed next free slot', agent.name)
    return {
      social_set_id: accountId,
      draft_id: draftId,
      version: updated.version,
      status: 'planned',
      plan_at: updated.planAt,
    }
  })
}
