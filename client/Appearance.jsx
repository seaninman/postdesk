import React, { useState } from 'react'
const pref = 'postdesk.appearance'
const system = window.matchMedia('(prefers-color-scheme: dark)')
function read() {
  try {
    return localStorage.getItem(pref) || 'system'
  } catch {
    return 'system'
  }
}
let choice = read()
function apply() {
  document.documentElement.dataset.theme = (choice === 'system' ? system.matches : choice === 'dark')
    ? 'dark'
    : 'light'
}
apply()
system.addEventListener('change', apply)
window.addEventListener('storage', (e) => {
  if (e.key === pref) {
    choice = read()
    apply()
  }
})
export function Appearance() {
  const [mode, select] = useState(choice)
  return (
    <label>
      Appearance
      <select
        value={mode}
        onChange={(e) => {
          choice = e.target.value
          apply()
          select(choice)
          try {
            localStorage.setItem(pref, choice)
          } catch {}
        }}
      >
        <option value="system">System</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  )
}
