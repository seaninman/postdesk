import React, { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { api, fmt } from './kit'

const metrics = {
  active: 'Total upvotes',
  upvotes: 'New upvotes',
  visitors: 'Unique visitors',
  conversionRate: 'Visitor conversion',
}

export function WebsiteAnalytics({ Trend }) {
  const [days, setDays] = useState(30)
  const [version, refresh] = useState(0)
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let current = true
    setReport(null)
    setError('')
    api('/api/website-analytics?days=' + days)
      .then((data) => {
        if (current) setReport(data)
      })
      .catch(() => {
        if (current) setError('Website analytics are unavailable. Try refreshing.')
      })
    return () => {
      current = false
    }
  }, [days, version])

  return (
    <section className="websiteReport">
      <div className="insRow insHeading">
        <h1>Website analytics</h1>
        <select
          aria-label="Website date range"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          {[7, 30, 90].map((n) => (
            <option key={n} value={n}>
              Last {n} days
            </option>
          ))}
        </select>
        <button className="btn secondary" onClick={() => refresh((n) => n + 1)}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !report ? (
        <p role="status">Loading website analytics…</p>
      ) : (
        <>
          <p className="webPeriod">
            Paid hosting interest · {fmt(report.series[0].day, 'UTC', 'LLL d')} to{' '}
            {fmt(report.series.at(-1).day, 'UTC', 'LLL d, yyyy')} UTC
            {report.series.length < days && ' · Tracking started during this period'}
          </p>
          <Trend
            report={report}
            labels={metrics}
            initialMetric="active"
            empty="Conversion appears after the first measured visit."
            note="Total upvotes shows the active public count at the end of each day and the current count for today. New upvotes excludes votes that have been undone."
          />
          <div className="insSync">
            <h2>How many visitors voted?</h2>
            <p>
              {report.totals.visitors ? (
                <>
                  <strong>
                    {report.converted.toLocaleString()} of {report.totals.visitors.toLocaleString()}
                  </strong>{' '}
                  measured browsers cast an active vote in this period.
                </>
              ) : (
                'No measured visits in this period yet.'
              )}
            </p>
            <p>
              Each browser counts once per period and once per day on the chart. Private browsing,
              clearing cookies or using multiple devices can change the estimate. Visitors who opt out can
              still vote.
            </p>
          </div>
        </>
      )}
    </section>
  )
}
