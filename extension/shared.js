// Shared by the background worker and the popup: which web pages are SDDG.
// To use the extension with another deployment, add its address here AND to "content_scripts" / "host_permissions"
// in manifest.json.
export const SDDG_URL_PATTERNS = ['http://localhost:5173/*', 'http://127.0.0.1:5173/*', 'https://sddg-eight.vercel.app/*']
export const SDDG_HOME = 'https://sddg-eight.vercel.app/projects'
export const MAX_LINES = 60
