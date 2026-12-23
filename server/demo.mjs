// Explicitly isolate the sample workspace, even when a live environment is configured.
process.env.POSTDESK_MODE = 'demo'
await import('./main.mjs')
