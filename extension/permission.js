// Chrome only shows the microphone prompt on a visible page, never in the hidden recorder, so it is asked here once.
document.getElementById('ask').addEventListener('click', async () => {
  const result = document.getElementById('result')
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    stream.getTracks().forEach((t) => t.stop())
    result.className = 'ok'
    result.textContent = 'Done. You can close this tab and start capture from the extension.'
    setTimeout(() => window.close(), 1500)
  } catch (e) {
    result.className = 'warn'
    result.textContent =
      e && e.name === 'NotAllowedError'
        ? 'Access was blocked. Click the icon at the right of the address bar to allow the microphone, then try again.'
        : `Could not open the microphone (${(e && e.name) || e}).`
  }
})
