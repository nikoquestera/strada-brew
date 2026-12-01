/**
 * Finance Configuration
 * Credentials are read from environment variables only. Never add literal fallbacks here.
 */

function requireEnv(name: string): string {
  const value = process.env[name]
  if (!value) {
    throw new Error(`Missing required environment variable ${name}. Set it in .env.local (local) or Vercel / GitHub secrets.`)
  }
  return value
}

export const financeConfig = {
  quinosCloud: {
    baseUrl: 'https://quinoscloud.com/cloud',
    loginUrl: 'https://quinoscloud.com/cloud/login',
    staffLoginUrl: 'https://quinoscloud.com/cloud/staffs/login',
    // Getters so a missing env var fails at login time, not at import/build time.
    get email(): string {
      return requireEnv('QUINOS_CLOUD_EMAIL')
    },
    get password(): string {
      return requireEnv('QUINOS_CLOUD_PASSWORD')
    },
  },
  // Google Drive spreadsheet for report backup
  googleDrive: {
    spreadsheetUrl: process.env.GOOGLE_DRIVE_SPREADSHEET_URL || 'https://docs.google.com/spreadsheets/d/YOUR_SHEET_ID',
    apiKey: process.env.GOOGLE_DRIVE_API_KEY || '',
  },
  // Accurate API (for next phase)
  accurate: {
    baseUrl: process.env.ACCURATE_API_URL || 'https://api.accurate.id',
    apiKey: process.env.ACCURATE_API_KEY || '',
  },
  // Supabase configuration
  supabase: {
    url: process.env.NEXT_PUBLIC_SUPABASE_URL || '',
    anonKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || '',
    serviceKey: process.env.SUPABASE_SERVICE_KEY || '',
  },
  // List of stores for filtering
  stores: [
    'Semanggi',
    'Pondok Indah',
    'Senayan City',
    'Kota Kasablanka',
    'Gateway Mall',
    'Plaza Indonesia',
    'Senayan Raya',
    'Epicentrum',
  ],
}

export default financeConfig
