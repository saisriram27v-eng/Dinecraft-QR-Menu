if (typeof window !== 'undefined') {
  // Public Supabase project values only. Never put a service-role key in this file.
  window.SUPABASE_URL = '';
  window.SUPABASE_ANON_KEY = '';
} else {
  const fs = require('fs');
  const url = process.env.SUPABASE_URL || '';
  const key = process.env.SUPABASE_ANON_KEY || '';
  fs.writeFileSync(__filename,
    `if (typeof window !== 'undefined') {\n  window.SUPABASE_URL = ${JSON.stringify(url)};\n  window.SUPABASE_ANON_KEY = ${JSON.stringify(key)};\n}\n`);
}
