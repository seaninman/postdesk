import { check } from './core.mjs'
import { saveVersion } from './review.mjs'

const offset = (at, delay) => new Date(Date.parse(at) + delay * 60000).toISOString()
const now = () => new Date().toISOString()

function draftForLaunch(store, item) {
  check(Number.isSafeInteger(item?.id) && item.id > 0, 'Choose a draft.')
  const draft = store.current(item.id, item.version, ['draft'])
  check(!draft.postedAt && !draft.receipts.length, 'Choose unpublished drafts.')
  return draft
}

// Called inside the owner calendar transaction. Follow-ups are never visible
// to the delivery scheduler until a successful original has a receipt.
export function launch(store, body, paused, transition) {
  check(body.confirm === true, 'Review the entire launch first.')
  const cancel = body.action === 'cancelLaunch'
  if (!cancel) {
    check(!paused, 'Publishing paused by the operator', 409)
    check(body.at !== 'now', 'Choose a future time.')
  }
  if (body.action === 'launch') {
    const root = draftForLaunch(store, body)
    check(
      Array.isArray(body.links) && body.links.length > 0 && body.links.length <= 7,
      'Choose 1 to 7 follow-ups.',
    )
    const accounts = new Set(root.targets.map((t) => t.accountId))
    const scheduled = transition(root.id, root.version, 'approve', body.at)
    const source = root.targets.find((t) => store.account(t.accountId).platform === 'x')
    for (const item of body.links) {
      const d = draftForLaunch(store, item)
      const { delay, kind } = item
      check(
        Number.isInteger(delay) && delay >= 0 && delay <= 10080,
        'Choose a delay of 0 to 10,080 minutes.',
      )
      check(['post', 'quote', 'manual'].includes(kind), 'Choose the follow-up type.')
      for (const t of d.targets) {
        check(!accounts.has(t.accountId), 'Choose a different profile for each post.')
        accounts.add(t.accountId)
      }
      if (kind !== 'post') {
        const [target] = d.targets
        check(
          source && d.targets.length === 1 && store.account(target.accountId).platform === 'x',
          'A linked quote needs an X original and a different X profile.',
        )
        check(
          !target.replyTo &&
            !target.quoteId &&
            !target.poll &&
            !target.article &&
            !target.replySettings &&
            !target.finisher &&
            target.posts.length === 1 &&
            !target.posts[0].mediaIds.length,
          'Use one text post for a linked quote.',
        )
        if (kind === 'quote')
          check(!store.live || store.quotes, 'Use a manual quote without X Enterprise access.')
      }
      const at = offset(scheduled.scheduledAt, delay)
      if (kind === 'manual') store.validate({ targets: d.targets }, null, 'browser')
      else transition(d.id, d.version, 'approve', at)
      store.run(
        "UPDATE drafts SET status='waiting',scheduledAt=?,version=version+1,updatedAt=? WHERE id=?",
        at,
        now(),
        d.id,
      )
      store.run(
        'INSERT INTO launchLinks(root,child,delay,kind) VALUES(?,?,?,?)',
        root.id,
        d.id,
        delay,
        kind,
      )
      store.event(store.draft(d.id), 'linked to launch as ' + kind)
    }
    store.event(scheduled, 'approved launch')
    return { ok: true }
  }

  check(Number.isSafeInteger(body.id), 'Choose a launch.')
  const links = store.all('SELECT * FROM launchLinks WHERE root=?', body.id)
  check(links.length, 'Launch changed. Refresh the calendar.', 409)
  const root = store.current(
    body.id,
    body.version,
    cancel ? ['scheduled', 'failed', 'uncertain', 'posted'] : ['scheduled'],
  )
  const updated =
    root.status === 'scheduled'
      ? transition(root.id, root.version, cancel ? 'cancel' : 'reschedule', body.at)
      : root
  for (const { child, delay, kind } of links) {
    const at = cancel ? null : offset(updated.scheduledAt, delay)
    if (!cancel && kind === 'post') store.validateSchedule(store.draft(child), at)
    check(
      store.run(
        "UPDATE drafts SET status=?,scheduledAt=?,version=version+1,updatedAt=? WHERE id=? AND status='waiting'",
        cancel ? 'draft' : 'waiting',
        at,
        now(),
        child,
      ).changes,
      'Launch changed. Refresh the calendar.',
      409,
    )
    store.event(store.draft(child), cancel ? 'removed from launch' : 'moved with launch')
  }
  if (cancel) store.run('DELETE FROM launchLinks WHERE root=?', root.id)
  store.event(updated, cancel ? 'canceled launch' : 'moved launch')
  return { ok: true }
}

// Relative delays start at actual delivery. Manual quotes stay manual even if
// Enterprise access is granted later. A lost entitlement can only downgrade.
export function releaseLaunch(store, original) {
  const links = store.all('SELECT * FROM launchLinks WHERE root=?', original.id)
  if (!links.length) return
  const source = original.targets.find((t) => store.account(t.accountId).platform === 'x')
  const receipt =
    source && original.receipts.find((r) => r.accountId === source.accountId && r.index === 0)
  for (const { child, delay, kind } of links) {
    const waiting = store.draft(child)
    check(waiting.status === 'waiting', 'Unexpected launch state.')
    const at = offset(original.postedAt, delay)
    const manual = kind === 'manual' || (kind === 'quote' && store.live && !store.quotes)
    const data = JSON.parse(store.get('SELECT data FROM drafts WHERE id=?', child).data)
    if (kind === 'post') store.validateSchedule(waiting, at)
    else {
      check(receipt && (!store.live || /^[1-9]\d{0,19}$/.test(receipt.id)), 'Missing X post ID.')
      data.targets[0].quoteId = store.live ? receipt.id : String(original.id)
      if (manual) data.planAt = at
      store.validate(data, null, manual ? 'browser' : 'api')
      saveVersion(store, waiting, data)
    }
    store.run(
      'UPDATE drafts SET status=?,data=?,scheduledAt=?,version=version+1,updatedAt=? WHERE id=?',
      manual ? 'draft' : 'scheduled',
      JSON.stringify(data),
      manual ? null : at,
      now(),
      child,
    )
    store.event(
      store.draft(child),
      manual ? 'quote ready for manual posting' : 'released from launch',
      'Worker',
    )
  }
  store.run('DELETE FROM launchLinks WHERE root=?', original.id)
}
