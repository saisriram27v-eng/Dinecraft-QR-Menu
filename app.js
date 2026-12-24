const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => `\u20B9${Number(n || 0).toFixed(2)}`;

const parseMenu = () => window.MENU.split('\n').flatMap(line => {
  const [category, veg, emoji, rest] = line.split('|');
  return rest.split(';').flatMap(group => {
    const [price, names] = group.split('=');
    return names.split(',').flatMap(item => {
      const [prefix, variants] = item.split('>');
      const namesToAdd = variants ? variants.split('/').map(v => `${prefix} ${v}`) : [prefix];
      return namesToAdd.map(name => ({ category, veg: +veg, emoji, name, price: +price }));
    });
  });
}).map((item, i) => ({ ...item, id: i + 1 }));
const MENU = parseMenu();
const CATEGORY_EMOJI = Object.fromEntries(MENU.map(item => [item.category, item.emoji]));
const itemVisualEmoji = item => item?.emoji || CATEGORY_EMOJI[item?.category || item?.category_name] || (item?.veg ? '\u{1F33F}' : '\u{1F356}');
const CATEGORY_PHOTO = {
  'Soups Veg': './assets/menu/soup.jpg',
  'Soups Non-Veg': './assets/menu/soup.jpg',
  'Salads': './assets/menu/salad.jpg',
  'Salads Non-Veg': './assets/menu/salad.jpg',
  'Egg Starters': './assets/menu/starters-nonveg.jpg',
  'Chinese Starters Non-Veg': './assets/menu/starters-nonveg.jpg',
  'Mutton, Fish & Prawn Starters': './assets/menu/starters-nonveg.jpg',
  'South Indian Starters': './assets/menu/starters-nonveg.jpg',
  'Indian Main Veg': './assets/menu/indian-curry.jpg',
  'Indian Main Non-Veg': './assets/menu/indian-curry.jpg',
  'South Indian Main': './assets/menu/indian-curry.jpg',
  'Chinese Main Veg': './assets/menu/chinese-main.jpg',
  'Chinese Main Non-Veg': './assets/menu/chinese-main.jpg',
  'Rice & Noodles': './assets/menu/chinese-main.jpg',
  'Rice & Pulav': './assets/menu/biryani.jpg',
  'Veg Biryani': './assets/menu/biryani.jpg',
  'Non-Veg Biryani': './assets/menu/biryani.jpg'
};
const foodImageHtml = (item, cls = 'pic') => {
  const category = item?.category || item?.category_name || '';
  const imgUrl = safeHttpsUrl(item?.image_url) || CATEGORY_PHOTO[category] || '';
  const fallback = esc(itemVisualEmoji(item));
  if (!imgUrl) return `<span class="${cls}" aria-hidden="true">${fallback}</span>`;
  return `<span class="${cls}"><img src="${esc(imgUrl)}" alt="${esc(item?.name || 'Dish')}" loading="lazy" data-fallback="${fallback}" style="width:100%;height:100%;object-fit:cover" onerror="this.parentNode.textContent=this.dataset.fallback"></span>`;
};

const configured = window.SUPABASE_URL && window.SUPABASE_ANON_KEY && window.supabase;
let client = null;
let adminClient = null;
let waiterClient = null;
let staffClient = null;
let customerClient = null;
const state = { view: 'customer', customer:null, customerSession:null, customerDuplicateSessions:[], profile: null, cart: {}, tableId: null, restaurant: null, menu: MENU, orders: [], requests: [], payments: [], paymentError: null, previousBills: [], previousBillsError: null, waiterPayments: [], realtime: [], staffRealtime: [], staffRealtimeRole: null, adminTab: 'Overview', waiterTab: 'Overview', adminMenuFilter: 'all', adminMenuCategory: 'all', adminMenuSort: 'default', adminBillingFilter: 'all', adminData: null, selectedAdminTable: null, customerTab: 'Menu', customerCategory: null, customerRenderedTab: null, customerJustPlaced: false, pendingCustomerOrderId: null, pendingCustomerOrderItems: [], pendingCustomerOrderError: null, assignedWaiter: null, waiterPresence: null, waiterPresenceError: null, waiterMuted: false, waiterSoundId: 'classic-bell', waiterSoundUserId: null, waiterNotifications: [], waiterRealtimeStatus: 'connecting', waiterAudioStatus: 'locked', customerRealtimeStatus: 'connecting' };

// Waiter availability and heartbeat
let waiterHeartbeat = null;
let waiterPresenceActive = false;
let waiterAudioContext = null;
const waiterNotificationIds = new Set();
const waiterRepeatingNotifications = new Map();
let waiterNotificationRecoveryTimer = null;
let waiterNotificationRecoveryInFlight = false;
let waiterRealtimeEverSubscribed = false;
let waiterRealtimeRecoveryPending = false;
let customerRefreshTimer = null;
let customerRefreshInFlight = false;
let customerRefreshPending = false;
let customerAutoLogoutTimer = null;
let customerAutoLogoutSessionId = null;
let staffRefreshTimer = null;
let staffRefreshInFlight = false;
let staffRefreshPending = false;
let queuedStaffRefreshRole = null;
let adminRealtimeEverSubscribed = false;

async function unlockWaiterAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      state.waiterAudioStatus = 'unavailable';
      return state.waiterAudioStatus;
    }
    waiterAudioContext = waiterAudioContext || new AudioContextClass();
    if (waiterAudioContext.state === 'suspended') await waiterAudioContext.resume();
    state.waiterAudioStatus = waiterAudioContext.state === 'running' ? 'ready' : 'locked';
  } catch (error) {
    state.waiterAudioStatus = 'unavailable';
    console.warn('[Waiter Audio]', error.message);
  }
  return state.waiterAudioStatus;
}

const DEFAULT_WAITER_SOUND_ID = 'classic-bell';
const WAITER_SOUND_OPTIONS = [
  {
    id: 'classic-bell',
    name: 'Classic Bell',
    description: 'Warm two-harmonic restaurant service bell.',
    isDefault: true
  },
  {
    id: 'soft-chime',
    name: 'Soft Chime',
    description: 'Gentle ascending two-note hospitality chime.',
    isDefault: false
  },
  {
    id: 'digital-ping',
    name: 'Digital Ping',
    description: 'Crisp high-clarity single POS ping.',
    isDefault: false
  },
  {
    id: 'triple-alert',
    name: 'Triple Alert',
    description: 'Three brisk attention pulses for busy shifts.',
    isDefault: false
  },
  {
    id: 'marimba',
    name: 'Marimba',
    description: 'Warm wooden percussive triad.',
    isDefault: false
  }
];

function waiterSoundStorageKey(userId) {
  return userId ? `dine-craft-waiter-sound:${userId}` : null;
}

function getWaiterSoundId(userId = state.waiterSoundUserId) {
  const key = waiterSoundStorageKey(userId);
  if (key) {
    try {
      const saved = localStorage.getItem(key);
      if (saved && WAITER_SOUND_OPTIONS.some(opt => opt.id === saved)) {
        return saved;
      }
    } catch {}
    return DEFAULT_WAITER_SOUND_ID;
  }
  return WAITER_SOUND_OPTIONS.some(opt => opt.id === state.waiterSoundId)
    ? state.waiterSoundId
    : DEFAULT_WAITER_SOUND_ID;
}

function saveWaiterSoundId(userId, soundId) {
  if (!WAITER_SOUND_OPTIONS.some(opt => opt.id === soundId)) return false;
  if (userId) state.waiterSoundUserId = userId;
  state.waiterSoundId = soundId;
  const key = waiterSoundStorageKey(userId);
  if (key) {
    try { localStorage.setItem(key, soundId); } catch {}
  }
  return true;
}

function synthesizeWaiterTone(soundId) {
  const now = waiterAudioContext.currentTime;
  const scheduleNote = (startOffset, freq, duration, type = 'sine', peak = 0.14, endFreq = null) => {
    const osc = waiterAudioContext.createOscillator();
    const gain = waiterAudioContext.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now + startOffset);
    if (endFreq) osc.frequency.exponentialRampToValueAtTime(endFreq, now + startOffset + duration);
    gain.gain.setValueAtTime(0.0001, now + startOffset);
    gain.gain.exponentialRampToValueAtTime(peak, now + startOffset + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
    osc.connect(gain);
    gain.connect(waiterAudioContext.destination);
    osc.start(now + startOffset);
    osc.stop(now + startOffset + duration + 0.02);
  };

  switch (soundId) {
    case 'soft-chime':
      scheduleNote(0, 523.25, 0.22, 'sine', 0.11);
      scheduleNote(0.14, 659.25, 0.30, 'sine', 0.12);
      break;
    case 'digital-ping':
      scheduleNote(0, 1046.5, 0.16, 'triangle', 0.13, 880);
      break;
    case 'triple-alert':
      scheduleNote(0, 880, 0.09, 'square', 0.07);
      scheduleNote(0.13, 880, 0.09, 'square', 0.07);
      scheduleNote(0.26, 1046.5, 0.13, 'square', 0.08);
      break;
    case 'marimba':
      scheduleNote(0, 440, 0.14, 'triangle', 0.15);
      scheduleNote(0.09, 554.37, 0.14, 'triangle', 0.14);
      scheduleNote(0.18, 659.25, 0.22, 'triangle', 0.15);
      break;
    case 'classic-bell':
    default:
      scheduleNote(0, 784, 0.32, 'sine', 0.14);
      scheduleNote(0, 1568, 0.22, 'sine', 0.05);
      break;
  }
}

function playWaiterNotificationSound(soundOverride = null, bypassMute = false) {
  if (state.waiterMuted && !bypassMute) return false;
  if (!waiterAudioContext || waiterAudioContext.state !== 'running') {
    if (waiterAudioContext) state.waiterAudioStatus = 'locked';
    return false;
  }
  try {
    const soundId = soundOverride && WAITER_SOUND_OPTIONS.some(opt => opt.id === soundOverride)
      ? soundOverride
      : getWaiterSoundId();
    synthesizeWaiterTone(soundId);
    state.waiterAudioStatus = 'ready';
    return true;
  } catch (error) {
    state.waiterAudioStatus = 'unavailable';
    console.warn('[Waiter Audio]', error.message);
    return false;
  }
}

async function previewWaiterNotificationSound(soundId) {
  await unlockWaiterAudio();
  playWaiterNotificationSound(soundId, true);
}

async function selectWaiterNotificationSound(soundId) {
  const { data: { user } } = await client.auth.getUser();
  const userId = user?.id || state.waiterSoundUserId;
  saveWaiterSoundId(userId, soundId);
  await unlockWaiterAudio();
  playWaiterNotificationSound(soundId, true);
  await renderWaiter();
}

async function getWaiterActiveSessionCount(userId) {
  const { count, error } = await client.from('sessions')
    .select('id', { count: 'exact', head: true })
    .eq('assigned_waiter_id', userId)
    .eq('open', true)
    .eq('paid', false);
  if (error) throw error;
  return count || 0;
}

function presenceStatusFromHeartbeat(presence, activeSessionCount) {
  const lastSeen = Date.parse(presence?.last_seen || '');
  const fresh = ['available', 'busy', 'offline'].includes(presence?.status) &&
    Number.isFinite(lastSeen) && Date.now() - lastSeen >= 0 &&
    Date.now() - lastSeen <= 90000;
  if (!fresh) return 'offline';
  return activeSessionCount > 0 ? 'busy' : 'available';
}

async function updateWaiterPresence(status = null) {
  const { data: { user } } = await client.auth.getUser();
  if (!user) return;

  const { data: current, error: readError } = await client.from('waiter_presence')
    .select('status')
    .eq('waiter_id', user.id)
    .maybeSingle();
  if (readError) throw readError;

  const now = new Date().toISOString();
  const activeCount = await getWaiterActiveSessionCount(user.id);
  const finalStatus = status === 'offline'
    ? 'offline'
    : activeCount > 0 ? 'busy' : 'available';
  const { error } = await client
    .from('waiter_presence')
    .upsert({
      waiter_id: user.id,
      status: finalStatus,
      last_seen: now,
      updated_at: now
    }, { onConflict: 'waiter_id' });

  if (error) {
    console.error('[Waiter Presence]', error.message);
    throw error;
  }
  state.waiterPresence = finalStatus;
  state.waiterPresenceError = null;
}

async function startWaiterHeartbeat(activateOnLogin = false) {
  stopWaiterHeartbeat();
  const { data: { user } } = await client.auth.getUser();
  if (!user) return;

  if (activateOnLogin) {
    const { data: presence, error } = await client.from('waiter_presence')
      .select('status')
      .eq('waiter_id', user.id)
      .maybeSingle();
    if (error) throw error;
    await updateWaiterPresence(!presence || presence.status === 'offline' ? 'available' : null);
  } else {
    await updateWaiterPresence();
  }

  waiterHeartbeat = setInterval(async () => {
    try {
      const { data: { user: heartbeatUser } } = await client.auth.getUser();
      if (!heartbeatUser) return;
      await updateWaiterPresence();
      if (waiterRealtimeRecoveryPending) {
        const recovered = await hydrateWaiterNotifications();
        waiterRealtimeRecoveryPending = !recovered;
        if (recovered) scheduleStaffRefresh('waiter');
      }
    } catch (error) {
      console.warn('[Waiter Heartbeat]', error.message);
    }
  }, 30000);
}

function stopWaiterHeartbeat() {
  if (waiterHeartbeat) {
    clearInterval(waiterHeartbeat);
    waiterHeartbeat = null;
  }
}

async function setWaiterAvailability(status) {
  try {
    await updateWaiterPresence(status === 'offline' ? 'offline' : null);
    const activeCount = await getWaiterActiveSessionCount((await client.auth.getUser()).data.user?.id);
    const resultingStatus = status === 'offline' ? 'offline' : activeCount > 0 ? 'busy' : 'available';
    alert(`Availability updated: ${resultingStatus}.`);
    if (resultingStatus === 'offline') state.waiterPresenceError = null;
    if (status !== 'offline') {
      await hydrateWaiterNotifications();
    }
    await renderWaiter();
  } catch (error) {
    alert(`Unable to update availability: ${error.message}`);
  }
}

async function toggleWaiterMute() {
  if (state.waiterMuted || state.waiterAudioStatus !== 'ready') {
    await unlockWaiterAudio();
    state.waiterMuted = state.waiterAudioStatus !== 'ready';
  } else {
    state.waiterMuted = true;
  }
  renderWaiter();
}

function staffClientForRole(role) {
  return role === 'admin' ? adminClient : waiterClient;
}

async function setupClient() {
  if (!configured) return null;
  const commonAuth = {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  };
  adminClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { ...commonAuth, storageKey: 'dine-craft-admin-auth' }
  });
  waiterClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { ...commonAuth, storageKey: 'dine-craft-waiter-auth' }
  });
  customerClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { ...commonAuth, storageKey: 'dine-craft-customer-auth' }
  });
  const path = location.pathname.replace(/\/+$/, '');
  staffClient = /\/staff\/admin(?:\/login)?$/.test(path) ? adminClient : waiterClient;
  client = /\/r\/[^/]+\/table\/[^/]+$/.test(path) ? customerClient : staffClient;
  await migrateLegacyAuthStorage();
  return client;
}

function isConclusivelyInvalidAuthError(error) {
  if (!error) return false;
  if (error.name === 'AuthRetryableFetchError' || error.status === 0 || Number(error.status) >= 500) {
    return false;
  }
  const codeOrMessage = `${error.code || ''} ${error.message || ''}`;
  if (/network|fetch|timeout|load failed/i.test(codeOrMessage)) return false;
  return (Number(error.status) === 400 || Number(error.status) === 401 || Number(error.status) === 403 || error.name === 'AuthApiError') &&
    /invalid|expired|refresh_token_not_found|bad_jwt|session_not_found|user_not_found|revoked/i.test(codeOrMessage);
}

async function classifyStoredRole(accessToken, refreshToken) {
  const probeClient = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
  const { data, error } = await probeClient.auth.setSession({
    access_token: accessToken,
    refresh_token: refreshToken
  });
  if (error || !data?.user) {
    return { role: null, session: null, error, conclusiveInvalid: isConclusivelyInvalidAuthError(error) };
  }
  const { data: profile, error: profileError } = await probeClient
    .from('profiles')
    .select('role')
    .eq('id', data.user.id)
    .maybeSingle();
  if (profileError) {
    return { role: null, session: data.session || null, error: profileError, conclusiveInvalid: false };
  }
  const validRole = ['admin', 'waiter', 'customer'].includes(profile?.role) ? profile.role : null;
  return { role: validRole, session: data.session || null, error: null, conclusiveInvalid: false };
}

async function commitMigratedSession(role, raw, accessToken, refreshToken, session) {
  if (role === 'admin') {
    const dest = 'dine-craft-admin-auth';
    if (localStorage.getItem(dest)) return false;
    await adminClient.auth.setSession({
      access_token: session?.access_token || accessToken,
      refresh_token: session?.refresh_token || refreshToken
    });
    return Boolean(localStorage.getItem(dest));
  }
  if (role === 'waiter') {
    const dest = 'dine-craft-waiter-auth';
    if (localStorage.getItem(dest)) return false;
    await waiterClient.auth.setSession({
      access_token: session?.access_token || accessToken,
      refresh_token: session?.refresh_token || refreshToken
    });
    return Boolean(localStorage.getItem(dest));
  }
  if (role === 'customer') {
    const dest = 'dine-craft-customer-auth';
    if (localStorage.getItem(dest)) return false;
    localStorage.setItem(dest, raw);
    return Boolean(localStorage.getItem(dest));
  }
  return false;
}

async function migrateLegacyAuthStorage() {
  for (const key of Object.keys(localStorage)) {
    if (!/^sb-.+-auth-token$/.test(key) || key.includes('dine-craft-')) continue;
    const raw = localStorage.getItem(key);
    if (!raw) continue;
    try {
      const stored = JSON.parse(raw);
      const accessToken = stored?.access_token || stored?.currentSession?.access_token;
      const refreshToken = stored?.refresh_token || stored?.currentSession?.refresh_token;
      if (!accessToken) {
        console.warn('[Authentication migration] Legacy session did not contain an access token; preserving key.');
        continue;
      }
      const tokenParts = String(accessToken).split('.');
      if (tokenParts.length !== 3 || !tokenParts[1]) {
        console.warn('[Authentication migration] Legacy access token format was invalid; preserving key.');
        continue;
      }
      const encodedPayload = tokenParts[1].replace(/-/g, '+').replace(/_/g, '/');
      const paddedPayload = encodedPayload + '='.repeat((4 - encodedPayload.length % 4) % 4);
      const payload = JSON.parse(atob(paddedPayload));
      const explicitlyAnonymous = payload.is_anonymous === true ||
        payload.app_metadata?.provider === 'anonymous';

      let role = null;
      let session = null;
      let conclusiveInvalid = false;
      if (explicitlyAnonymous) {
        role = 'customer';
      } else if (refreshToken) {
        ({ role, session, conclusiveInvalid } = await classifyStoredRole(accessToken, refreshToken));
      }

      if (role) {
        const migrated = await commitMigratedSession(role, raw, accessToken, refreshToken, session);
        if (migrated) localStorage.removeItem(key);
      } else if (conclusiveInvalid) {
        localStorage.removeItem(key);
      }
    } catch (error) {
      console.warn('[Authentication migration] Legacy session could not be classified safely.', error.message);
    }
  }

  const sharedStaffKey = 'dine-craft-staff-auth';
  const sharedRaw = localStorage.getItem(sharedStaffKey);
  if (!sharedRaw) return;
  try {
    const stored = JSON.parse(sharedRaw);
    const accessToken = stored?.access_token || stored?.currentSession?.access_token;
    const refreshToken = stored?.refresh_token || stored?.currentSession?.refresh_token;
    if (!accessToken || !refreshToken) {
      console.warn('[Authentication migration] Shared staff session is missing tokens; preserving key.');
      return;
    }
    const { role, session, conclusiveInvalid } = await classifyStoredRole(accessToken, refreshToken);
    if (role) {
      const migrated = await commitMigratedSession(role, sharedRaw, accessToken, refreshToken, session);
      if (migrated) localStorage.removeItem(sharedStaffKey);
    } else if (conclusiveInvalid) {
      localStorage.removeItem(sharedStaffKey);
    }
  } catch (error) {
    console.warn('[Authentication migration] Shared staff session could not be migrated safely.', error.message);
  }
}

function render(html) { $('a').innerHTML = html; }
function restaurantName() { return state.restaurant?.name || 'Dine Craft'; }

function customerRoute() {
  const path = location.pathname.replace(/\/+$/, '');
  const match = path.match(/\/r\/[^/]+\/table\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function customerCartStorageKey(userId = state.profile?.id) {
  return state.tableId && userId ? `dine-craft-cart:${state.tableId}:${userId}` : null;
}

function saveCustomerCart(userId = state.profile?.id) {
  const key = customerCartStorageKey(userId);
  if (!key) return;
  try {
    const clean = Object.fromEntries(Object.entries(state.cart || {}).filter(([, qty]) => Number(qty) > 0));
    if (Object.keys(clean).length) localStorage.setItem(key, JSON.stringify(clean));
    else localStorage.removeItem(key);
  } catch {}
}

function restoreCustomerCart(userId = state.profile?.id) {
  const key = customerCartStorageKey(userId);
  if (!key) return;
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const restored = {};
      for (const [id, qtyValue] of Object.entries(parsed)) {
        const qty = Math.floor(Number(qtyValue));
        if (qty > 0 && state.menu.some(item => String(item.id) === String(id))) {
          restored[id] = qty;
        }
      }
      state.cart = restored;
    }
  } catch {}
}

function clearCustomerCartStorage(userId = state.profile?.id) {
  const key = customerCartStorageKey(userId);
  if (!key) return;
  try { localStorage.removeItem(key); } catch {}
}

async function ensureAnonCustomer() {
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  if (!data.session) {
    const { error: signInError } = await client.auth.signInAnonymously();
    if (signInError) throw signInError;
  }
}

async function loadCustomerProfile() {
  const { data, error: authError } = await client.auth.getUser();
  if (authError) throw authError;
  const user = data.user;
  if (!user) return null;
  const { data: profile, error } = await client.from('profiles').select('id,name,phone,role').eq('id', user.id).maybeSingle();
  if (error) throw error;
  return profile;
}

async function customerLogin() {
  const name = $('customerName').value.trim();
  const phone = $('customerPhone').value.trim();
  if (name.length < 2) return alert('Please enter your name.');
  if (!/^[6-9]\d{9}$/.test(phone.replace(/\D/g, '').slice(-10))) return alert('Please enter a valid 10-digit mobile number.');
  await ensureAnonCustomer();
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError) return alert(`Customer authentication failed: ${authError.message}`);
  const user = authData.user;
  if (!user) return alert('Customer authentication did not return a user. Please try again.');
  const { error } = await client.from('profiles').upsert({ id: user.id, name, phone, role: 'customer' }, { onConflict: 'id' });
  if (error) return alert(error.message);
  state.profile = await loadCustomerProfile();
  state.view = 'customer';
  await loadCustomerData();
  renderCustomer();
  subscribe();
}

async function ensureCustomerSession() {
  const { data: authData, error: authError } = await client.auth.getUser();
  if (authError) throw authError;
  const user = authData.user;

  if (!user || !state.restaurant?.id || !state.tableId) {
    throw new Error('Customer, restaurant or table information missing.');
  }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('id,role')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) throw profileError;
  if (profile?.role !== 'customer') {
    throw new Error('Customer profile could not be verified; session creation was not attempted.');
  }

  const { data: existingRows, error: findError } = await client
    .from('sessions')
    .select('*')
    .eq('restaurant_id', state.restaurant.id)
    .eq('table_id', state.tableId)
    .eq('customer_id', user.id)
    .eq('open', true)
    .eq('paid', false)
    .order('created_at', { ascending: false })
    .limit(10);

  if (findError) throw findError;

  const existing = (existingRows || []).filter(row =>
    row.open === true &&
    row.paid !== true &&
    String(row.status || '').toLowerCase() !== 'closed');
  if (existing.length) {
    state.customerDuplicateSessions = existing.length > 1 ? existing : [];
    state.customerSession = existing[0];
    return existing[0];
  }
  state.customerDuplicateSessions = [];

  console.log('[Customer session debug]', {

    restaurantId: state.restaurant?.id,

    tableId: state.tableId

  });


  const { data: created, error: createError } = await client
    .from('sessions')
    .insert({
      restaurant_id: state.restaurant.id,
      table_id: state.tableId,
      customer_id: user.id,
      open: true,
      paid: false
    })
    .select('*')
    .single();

  if (!createError) {
    state.customerSession = created;
    return created;
  }

  console.error('[Customer session insert]', {
    code: createError.code || null,
    message: createError.message || null,
    profileRole: profile.role,
    customerMatchesProfile: user.id === profile.id
  });

  if (createError.code === '23505') {
    const { data: concurrent, error: retryError } = await client
      .from('sessions')
      .select('*')
      .eq('restaurant_id', state.restaurant.id)
      .eq('table_id', state.tableId)
      .eq('customer_id', user.id)
      .eq('open', true)
      .eq('paid', false)
      .order('created_at', { ascending: false })
      .limit(10);

    const concurrentValid = (concurrent || []).filter(row =>
      row.open === true &&
      row.paid !== true &&
      String(row.status || '').toLowerCase() !== 'closed');
    if (!retryError && concurrentValid.length) {
      state.customerDuplicateSessions = concurrentValid.length > 1 ? concurrentValid : [];
      state.customerSession = concurrentValid[0];
      return concurrentValid[0];
    }
  }

  throw createError;
}
async function loadCustomerData() {
  const user = (await client.auth.getUser()).data.user;
  if (!user) throw new Error('Customer login required.');

  const { data: restaurant, error: restaurantError } = await client
    .from('restaurants')
    .select('*')
    .eq('slug', 'dine-craft')
    .maybeSingle();

  if (restaurantError) throw restaurantError;
  if (!restaurant) throw new Error('Dine Craft restaurant configuration was not found.');
  state.restaurant = restaurant;

  const { data: menu, error: menuError } = await client
    .from('menu_items')
    .select('*')
    .eq('restaurant_id', restaurant?.id)
    .eq('available', true);

  if (menuError) throw menuError;
  if (menu?.length) state.menu = menu;

  const { data: customerSessions, error: sessionError } = await client
    .from('sessions')
    .select('*')
    .eq('customer_id', user.id)
    .order('created_at', { ascending: false })

  if (sessionError) throw sessionError;
  const sessionRows = (customerSessions || []).filter(row =>
    row.restaurant_id === restaurant.id && row.table_id === state.tableId);
  const activeRows = sessionRows.filter(row =>
    row.open === true &&
    row.paid !== true &&
    String(row.status || '').toLowerCase() !== 'closed');
  state.customerDuplicateSessions = activeRows.length > 1 ? activeRows : [];
  const session = activeRows[0] || null;
  state.customerSession = session || null;
  state.assignedWaiter = null;
  if (session?.assigned_waiter_id) {
    const { data: waiterName, error: waiterNameError } = await client
      .rpc('get_my_assigned_waiter_name');

    if (waiterNameError) {
      console.warn('[Customer waiter assignment]', waiterNameError.message);
      state.assignedWaiter = null;
    } else {
      state.assignedWaiter = waiterName ? { name: waiterName } : null;
    }
  }

  if (session) {
    const { data: orders, error: ordersError } = await client
      .from('orders')
      .select('*, order_items(*)')
      .eq('customer_id', user.id)
      .eq('table_id', state.tableId)
      .eq('session_id', session.id)
      .order('created_at', { ascending: false });

    if (ordersError) throw ordersError;
    state.orders = orders || [];

    const { data: requests, error: requestsError } = await client
      .from('service_requests')
      .select('*')
      .eq('created_by', user.id)
      .eq('table_id', state.tableId)
      .eq('session_id', session.id)
      .order('created_at', { ascending: false });

    if (requestsError) throw requestsError;
    state.requests = requests || [];
  } else {
    state.orders = [];
    state.requests = [];
  }

  const previousSessionRows = (customerSessions || []).filter(row =>
    row.restaurant_id === restaurant.id &&
    row.id !== session?.id &&
    (row.paid || String(row.payment_status || '').toLowerCase() === 'paid'));
  const paymentSessionIds = [...new Set([
    ...(session ? [session.id] : []),
    ...previousSessionRows.map(row => row.id)
  ])];
  state.paymentError = null;
  state.previousBillsError = null;
  state.payments = [];
  let customerPayments = [];
  if (paymentSessionIds.length) {
    const { data: payments, error: paymentsError } = await client.rpc('get_customer_payments', {
      p_session_ids: paymentSessionIds
    });
    if (paymentsError) {
      state.paymentError = paymentsError.message;
      state.previousBillsError = previousSessionRows.length ? paymentsError.message : null;
      console.warn('[Customer payments]', paymentsError.message);
    } else {
      customerPayments = payments || [];
      state.payments = customerPayments.filter(payment => payment.session_id === session?.id);
    }
  }

  state.previousBills = [];
  if (previousSessionRows.length) {
    const sessionIds = previousSessionRows.map(row => row.id);
    const historyOrdersResult = await client.from('orders')
      .select('*, order_items(*)')
      .eq('customer_id', user.id)
      .in('session_id', sessionIds)
      .order('created_at', { ascending: false });

    if (historyOrdersResult.error) throw historyOrdersResult.error;
    if (state.paymentError) state.previousBillsError = state.paymentError;
    state.previousBills = previousSessionRows.map(historySession => ({
      session: historySession,
      orders: (historyOrdersResult.data || []).filter(order => order.session_id === historySession.id),
      payment: customerPayments.find(payment => payment.session_id === historySession.id) || null
    }));
  }

  if (!state.customerJustPlaced && Object.keys(state.cart || {}).length === 0) {
    restoreCustomerCart(user.id);
  }

  scheduleCustomerAutoLogout();
}

function scheduleCustomerAutoLogout() {
  if (state.customerSession) {
    if (customerAutoLogoutTimer) clearTimeout(customerAutoLogoutTimer);
    customerAutoLogoutTimer = null;
    customerAutoLogoutSessionId = null;
    return;
  }

  const paidBills = (state.previousBills || [])
    .filter(bill =>
      bill.session?.paid === true &&
      String(bill.payment?.status || '').toLowerCase() === 'paid'
    )
    .map(bill => ({
      sessionId: bill.session.id,
      confirmedAt: bill.payment?.confirmed_at || bill.session?.closed_at
    }))
    .filter(bill => bill.confirmedAt && Number.isFinite(new Date(bill.confirmedAt).getTime()))
    .sort((a, b) => new Date(b.confirmedAt) - new Date(a.confirmedAt));

  const latestPaidBill = paidBills[0];

  if (!latestPaidBill) {
    if (customerAutoLogoutTimer) clearTimeout(customerAutoLogoutTimer);
    customerAutoLogoutTimer = null;
    customerAutoLogoutSessionId = null;
    return;
  }

  if (customerAutoLogoutSessionId === latestPaidBill.sessionId && customerAutoLogoutTimer) return;

  if (customerAutoLogoutTimer) clearTimeout(customerAutoLogoutTimer);

  customerAutoLogoutSessionId = latestPaidBill.sessionId;
  const remaining = 60000 - (Date.now() - new Date(latestPaidBill.confirmedAt).getTime());
  if (remaining <= 0) {
    customerAutoLogoutSessionId = null;
    return;
  }

  customerAutoLogoutTimer = setTimeout(async () => {
    customerAutoLogoutTimer = null;
    await customerLogout();
  }, Math.max(0, remaining));
}

async function placeOrder() {
  if (state.pendingCustomerOrderId) {
    return retryPendingCustomerOrderItems();
  }
  if (state.payments.some(payment => payment.status === 'pending')) {
    return alert('A payment is pending for this session. Complete or cancel it before ordering again.');
  }

  const entries = Object.entries(state.cart)
    .filter(([, quantity]) => quantity > 0);

  if (!entries.length) return;

  try {
    const user = (await client.auth.getUser()).data.user;
    if (!user) throw new Error('Customer login required.');

    const session = await ensureCustomerSession();

    const items = entries.map(([id, quantity]) => {
      const item = state.menu.find(x => String(x.id) === id);
      if (!item) throw new Error(`Menu item ${id} not found.`);

      return {
        menu_item_id:
          typeof item.id === 'string' && item.id.includes('-')
            ? item.id : null,
        name: item.name,
        price: Number(item.price),
        quantity
      };
    });

    const { data: order, error } = await client
      .from('orders')
      .insert({
        restaurant_id: state.restaurant.id,
        table_id: state.tableId,
        customer_id: user.id,
        session_id: session.id,
        assigned_waiter_id: session.assigned_waiter_id || null,
        status: 'new',
        notes: $('orderNote')?.value || ''
      })
      .select('id')
      .single();

    if (error) throw error;

    state.pendingCustomerOrderId = order.id;

    const orderItems = items.map(item => ({
      ...item,
      order_id: order.id
    }));

    const { error: itemsError } = await client
      .from('order_items')
      .insert(orderItems);

    if (itemsError) {
      state.pendingCustomerOrderItems = orderItems;
      state.pendingCustomerOrderError = itemsError.message;
      state.customerTab = 'Track';
      renderCustomer();
      return alert(`Order was created, but items failed to save: ${itemsError.message}. The cart is preserved. Retry saving items without creating another order.`);
    }

    state.pendingCustomerOrderId = null;
    state.pendingCustomerOrderItems = [];
    state.pendingCustomerOrderError = null;
    state.cart = {};
    clearCustomerCartStorage(user.id);
    state.customerJustPlaced = true;
    state.customerTab = 'Track';

    await loadCustomerData();
    renderCustomer();

  } catch (error) {
    alert(`Order failed: ${error.message}`);
  }
}

async function retryPendingCustomerOrderItems() {
  if (!state.pendingCustomerOrderId) return;
  try {
    const { data: existingItems, error: readError } = await client
      .from('order_items')
      .select('id')
      .eq('order_id', state.pendingCustomerOrderId);
    if (readError) throw readError;
    if (!existingItems?.length) {
      if (!state.pendingCustomerOrderItems.length) {
        throw new Error('The saved item details are unavailable. Do not retry blindly; contact staff.');
      }
      const { error: insertError } = await client
        .from('order_items')
        .insert(state.pendingCustomerOrderItems);
      if (insertError) throw insertError;
    }

    state.pendingCustomerOrderId = null;
    state.pendingCustomerOrderItems = [];
    state.pendingCustomerOrderError = null;
    state.cart = {};
    clearCustomerCartStorage();
    state.customerJustPlaced = true;
    state.customerTab = 'Track';
    await loadCustomerData();
    renderCustomer();
    alert('Order items saved successfully.');
  } catch (error) {
    state.pendingCustomerOrderError = error.message;
    renderCustomer();
    alert(`Unable to retry order items: ${error.message}`);
  }
}

async function subscribe() {
  if (state.realtime?.length || !client) return;
  const tables = ['orders', 'order_items', 'service_requests', 'sessions'];
  try {
    const { error: paymentsTableError } = await client.from('payments').select('id').limit(0);
    if (!paymentsTableError) tables.push('payments');
    else console.warn('[Customer Realtime payments]', paymentsTableError.message);
  } catch (error) {
    console.warn('[Customer Realtime payments]', error.message);
  }

  state.realtime = tables.map((table, index) => client
    .channel(`customer-${table}-${index}-${Date.now()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table }, payload =>
      scheduleCustomerRefresh(payload))
    .subscribe(status => {
      state.customerRealtimeStatus = status;
      if (status === 'SUBSCRIBED') scheduleCustomerRefresh();
      else if (status !== 'CHANNEL_ERROR' && status !== 'TIMED_OUT') console.warn(`[Customer Realtime ${table}]`, status);
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        console.warn(`[Customer Realtime ${table}]`, status);
      }
    }));
}

async function unsubscribeCustomerRealtime() {
  if (!state.realtime?.length || !client) return;
  await Promise.all(state.realtime.map(channel => client.removeChannel(channel)));
  state.realtime = [];
}

function scheduleCustomerRefresh() {
  if (customerRefreshTimer) clearTimeout(customerRefreshTimer);
  customerRefreshTimer = setTimeout(async () => {
    customerRefreshTimer = null;
    if (customerRefreshInFlight) {
      customerRefreshPending = true;
      return;
    }
    customerRefreshInFlight = true;
    try {
      await loadCustomerData();
      if (state.profile?.role === 'customer') renderCustomer();
    } catch (error) {
      console.error('[Customer Realtime refresh]', error.message);
    } finally {
      customerRefreshInFlight = false;
      if (customerRefreshPending) {
        customerRefreshPending = false;
        scheduleCustomerRefresh();
      }
    }
  }, 150);
}

function renderCustomer(category = null) {
  const prevTab = state.customerRenderedTab || state.customerTab;
  const prevCategory = state.customerCategory;
  const savedScrollX = window.scrollX;
  const savedScrollY = window.scrollY;
  const savedCatTabsScroll = document.querySelector('.category-tabs')?.scrollLeft ?? 0;
  const savedMainTabsScroll = document.querySelector('.main-tabs')?.scrollLeft ?? 0;
  const savedOrderNote = $('orderNote')?.value;
  const orderNoteFocused = document.activeElement?.id === 'orderNote';

  const categories = [...new Set(state.menu.map(item => item.category || item.category_name).filter(Boolean))];
  const requestedCategory = category || state.customerCategory;
  const activeCategory = requestedCategory && categories.includes(requestedCategory) ? requestedCategory : categories[0];
  state.customerCategory = activeCategory || null;
  const visible = activeCategory ? state.menu.filter(item => (item.category || item.category_name) === activeCategory) : state.menu;
  const cartEntries = Object.entries(state.cart).filter(([, quantity]) => quantity > 0);
  const cartCount = cartEntries.reduce((sum, [, quantity]) => sum + quantity, 0);
  const cartTotal = cartEntries.reduce((sum, [id, quantity]) => {
    const item = state.menu.find(x => String(x.id) === id);
    return sum + (item ? Number(item.price) * quantity : 0);
  }, 0);
  const menuHtml = visible.map(item => {
    const qty = state.cart[item.id] || 0;
    const picHtml = foodImageHtml(item, 'pic');
    const descText = item.description || item.category || item.category_name || '';
    return `
    <div class="menu-card ${qty ? 'in-cart' : ''}">${picHtml}
      <div class="menu-card-body">
        <div class="menu-card-title"><span class="diet-badge ${item.veg ? '' : 'nonveg'}" title="${item.veg ? 'Vegetarian' : 'Non-vegetarian'}"></span><span>${esc(item.name)}</span></div>
        ${descText ? `<small class="menu-card-desc">${esc(descText)}</small>` : ''}
        <div class="menu-card-meta">
          <span class="menu-price">${money(item.price)}</span>
          <span class="qty-controls">${qty ? `<button class="qty-btn" onclick="changeCart('${esc(item.id)}',-1)" aria-label="Decrease quantity">\u2212</button><span class="qty-count">${qty}</span><button class="qty-btn p" onclick="changeCart('${esc(item.id)}',1)" aria-label="Increase quantity">+</button>` : `<button class="p" onclick="changeCart('${esc(item.id)}',1)">Add</button>`}</span>
        </div>
      </div>
    </div>`;
  }).join('');
  const cartHtml = cartEntries.map(([id, quantity]) => {
    const item = state.menu.find(x => String(x.id) === id);
    return item ? `<div class="row"><span>${quantity} \u00D7 ${esc(item.name)}</span><b class="money-val">${money(item.price * quantity)}</b></div>` : '';
  }).join('');
  const ordersHtml = state.orders.map(order => `
    <div class="box"><div class="row"><b>\u{1F6CE}\u{FE0F} Order #${esc(String(order.id).slice(0,8))}</b><span class="status-pill ${esc(String(order.status || '').toLowerCase())}">${esc(customerOrderStatus(order.status))}</span></div>
      ${(order.order_items || []).map(line => `<div class="row"><span>${line.quantity} \u00D7 ${esc(line.name)}</span></div>`).join('')}
    </div>`).join('') || '<div class="box"><p>No orders yet.</p></div>';
  const billOrders = state.orders.filter(isBillableOrder);
  const billOrdersHtml = billOrders.map(order => `
    <div class="box"><div class="row"><b>\u{1F6CE}\u{FE0F} Order #${esc(String(order.id).slice(0,8))}</b><span class="status-pill ${esc(String(order.status || '').toLowerCase())}">${esc(customerOrderStatus(order.status))}</span></div>
      ${(order.order_items || []).map(line => `<div class="row"><span>${line.quantity} \u00D7 ${esc(line.name)}</span><span class="money-val">${money(Number(line.price || 0) * Number(line.quantity || 0))}</span></div>`).join('')}
    </div>`).join('') || '<div class="box"><p>No billable orders yet.</p></div>';
  const requestsHtml = state.requests.map(request => `<div class="row"><span>\u{1F514} ${esc(request.request_type)}</span><span class="status-pill ${esc(String(request.status || '').toLowerCase())}">${esc(request.status)}</span></div>`).join('') || '<p>No requests.</p>';
  const runningTotal = billOrders.reduce((sum, order) => sum + (order.order_items || []).reduce((lineSum, line) => lineSum + Number(line.price || 0) * Number(line.quantity || 0), 0), 0);
  const bill = sessionBillSummary(state.customerSession, state.orders);
  const currentPayment = currentCustomerPayment();
  const paymentMatchesBill = !currentPayment || Math.abs(Number(currentPayment.amount) - bill.total) < 0.005;
  const upiReady = restaurantUpiReady();
  const staticQrUrl = safeHttpsUrl(state.restaurant?.settings?.upi_static_qr_url);
  const paymentPanel = state.paymentError
    ? '<div class="box n">Payment setup is unavailable. Please contact restaurant staff.</div>'
    : !state.customerSession
      ? '<div class="box">Place an order to start a bill.</div>'
      : currentPayment?.status === 'paid'
        ? `<div class="box"><b>\u2705 Payment Confirmed</b><p>${esc(currentPayment.method.toUpperCase())} \u00B7 <span class="money-val">${money(currentPayment.amount)}</span> \u00B7 Ref ${esc(currentPayment.payment_reference)}</p>
            <button class="p" onclick="downloadCustomerReceipt('${esc(currentPayment.id)}')">\u{1F9FE} Download Receipt</button></div>`
        : currentPayment?.status === 'pending'
          ? `<div class="box"><b>\u{1F4B3} Payment pending</b><p>${esc(currentPayment.method.toUpperCase())} \u00B7 <span class="money-val">${money(currentPayment.amount)}</span> \u00B7 Ref ${esc(currentPayment.payment_reference)}</p>
              ${currentPayment.method === 'cash' ? '<p>Cash payment requested. Please pay your waiter.</p>' : paymentMatchesBill
                ? `<p>Scan this dynamic UPI QR using a UPI-compatible app. The waiter must independently verify payment.</p>
                   <div id="customerUpiQr" class="upi-qr-box"></div>
                   <p>Amount: <b class="money-val">${money(currentPayment.amount)}</b> \u00B7 UPI ID: <b>${esc(currentPayment.upi_vpa)}</b></p>
                   <div class="btn-group"><button onclick="copyPaymentUpiId('${esc(currentPayment.upi_vpa)}')">Copy UPI ID</button>
                   <a class="p" href="${esc(upiPayUri(currentPayment))}">Open UPI App</a></div>
                   ${staticQrUrl ? `<p><small>Reference QR only; use the bill-specific QR above to pay.</small></p><img src="${esc(staticQrUrl)}" alt="Restaurant reference QR" style="max-width:180px">` : ''}`
                : '<p class="n">The bill changed after this request. Do not use this QR; ask the waiter to cancel and reissue the payment request.</p>'}</div>`
          : state.customerSession.open === false || state.customerSession.paid
            ? '<div class="box">This session is closed. Payment was not confirmed.</div>'
            : `<div class="box"><h3>\u{1F4B3} Pay <span class="money-val">${money(bill.total)}</span></h3>
                <p>Select exactly one payment method. Payment is confirmed only by authorized staff.</p>
                <div class="btn-group"><button class="p" onclick="requestCustomerPayment('cash')">Cash</button>
                <button onclick="requestCustomerPayment('upi')" ${upiReady ? '' : 'disabled'}>UPI</button></div>
                ${upiReady ? '' : '<p><small>UPI is disabled until the restaurant configures its UPI ID and payee name.</small></p>'}
              </div>`;
  const previousBillsHtml = state.previousBillsError
    ? '<p class="n">Previous bills are temporarily unavailable.</p>'
    : state.previousBills.map(record => {
      const previousBill = sessionBillSummary(record.session, record.orders);
      const payment = record.payment;
      return `<div class="box"><b>\u{1FA91} Table ${esc(record.session.table_id)} \u00B7 ${esc(payment?.payment_reference || `Session ${String(record.session.id).slice(0,8)}`)}</b>
        <p><small>${esc(record.session.closed_at || record.session.created_at || '')} \u00B7 <span class="money-val">${money(payment?.amount ?? previousBill.total)}</span></small></p>
        ${(record.orders || []).filter(isBillableOrder).flatMap(order => (order.order_items || []).map(item =>
          `<div class="row"><span>${Number(item.quantity)} \u00D7 ${esc(item.name)}</span><span class="money-val">${money(Number(item.price) * Number(item.quantity))}</span></div>`)).join('')}
        ${payment?.status === 'paid' ? `<p>\u2705 Paid by ${esc(payment.method.toUpperCase())}</p><button class="p" onclick="downloadCustomerReceipt('${esc(payment.id)}')">\u{1F9FE} Download Receipt</button>` : '<p>Payment record unavailable.</p>'}</div>`;
    }).join('') || '<div class="box"><p>No previous paid bills.</p></div>';
  render(`<header><b>\u{1F37D}\u{FE0F} ${esc(restaurantName())}</b><span>\u{1FA91} Table ${esc(state.tableId)}</span><button onclick="customerLogout()">Customer logout</button></header><main>
    <div class="customer-hero"><h1>${esc(restaurantName())}</h1><span class="status-pill ok">\u{1FA91} Table ${esc(state.tableId)}</span></div>
    <div class="tabs main-tabs">
      <button class="${state.customerTab === 'Menu' ? 'on' : ''}" onclick="setCustomerTab('Menu')">\u{1F4CB} Menu</button>
      <button onclick="setCustomerTab('Menu')">\u{1F37D}\u{FE0F} Order More</button>
      <button class="${state.customerTab === 'Track' ? 'on' : ''}" onclick="setCustomerTab('Track')">\u{1F6CE}\u{FE0F} Track Order</button>
      <button class="${state.customerTab === 'Requests' ? 'on' : ''}" onclick="setCustomerTab('Requests')">\u{1F514} Requests</button>
      <button class="${state.customerTab === 'Bill' ? 'on' : ''}" onclick="setCustomerTab('Bill')">\u{1F4B3} Running Bill</button>
      <button class="${state.customerTab === 'Previous Bill' ? 'on' : ''}" onclick="setCustomerTab('Previous Bill')">\u{1F9FE} Previous Bill</button>
    </div>
    ${state.customerTab === 'Menu' ? `

    <div class="tabs category-tabs">${categories.map(c => `<button class="${c === activeCategory ? 'on' : ''}" onclick="renderCustomer(${JSON.stringify(c).replace(/"/g, '&quot;')})">${esc(CATEGORY_EMOJI[c] ? CATEGORY_EMOJI[c] + ' ' : '')}${esc(c)}</button>`).join('')}</div>
    <div class="customer-layout">
      <div class="customer-menu-pane">
        <div class="category-header"><h2>${esc(CATEGORY_EMOJI[activeCategory] ? CATEGORY_EMOJI[activeCategory] + ' ' : '')}${esc(activeCategory)}</h2><small>${visible.length} item${visible.length === 1 ? '' : 's'}</small></div>
        <div class="menu-grid">${menuHtml || '<div class="box"><p>No menu items are available.</p></div>'}</div>
      </div>
      <aside class="customer-cart-pane">
        <div class="box cart-card"><h2><span>\u{1F6D2} Your cart</span>${cartCount ? `<span class="status-pill warn">${cartCount} item${cartCount === 1 ? '' : 's'}</span>` : ''}</h2>${cartHtml || '<p>Your cart is empty. Tap Add on any dish to begin.</p>'}
          <div class="cart-total-row"><span>Cart total</span><h3>${money(cartTotal)}</h3></div>
          <div class="cart-actions">
            <input id="orderNote" placeholder="Special instructions (e.g., less spicy, no onion)" style="width:100%">
            ${cartEntries.length ? state.payments.some(payment => payment.status === 'pending')
              ? '<p class="n">A payment is pending for this session. Complete or cancel it before ordering again.</p>'
              : '<button class="p" onclick="placeOrder()">\u{1F6CE}\u{FE0F} Place order</button>' : ''}
          </div>
        </div>
      </aside>
    </div>` : ''}
    ${state.customerTab === 'Track' ? `${state.customerJustPlaced ? '<div class="box"><b>\u2705 Order placed successfully</b></div>' : ''}
      ${state.pendingCustomerOrderId ? `<div class="box n"><b>Order items need retry</b><p>The order was created, but its items may not have saved.</p><button class="p" onclick="retryPendingCustomerOrderItems()">Retry saving items</button></div>` : ''}
      ${state.customerDuplicateSessions.length > 1 ? `<div class="box n"><b>Duplicate active sessions detected</b><p>${state.customerDuplicateSessions.length} open sessions exist for this table. Staff may need to reconcile them. This app is using one session only.</p></div>` : ''}
      <div class="box"><b>\u{1F468}\u{200D}\u{1F373} Waiter assignment:</b> ${state.customerSession?.assigned_waiter_id
        ? (state.assignedWaiter?.name ? esc(state.assignedWaiter.name) : 'Assigned (name unavailable)')
        : 'Waiting for waiter assignment'}</div>
      <h2>\u{1F6CE}\u{FE0F} My orders</h2>${ordersHtml}<div class="box cart-total-row"><span>Running total</span><h3>${money(runningTotal)}</h3></div>` : ''}
    ${state.customerTab === 'Requests' ? `<div class="tabs">${['Call waiter','Water','Assistance','Bill'].map(type => `<button onclick="customerRequest('${type}')">\u{1F514} ${type === 'Call waiter' ? type : 'Request ' + type.toLowerCase()}</button>`).join('')}</div>
      <h2>\u{1F514} Requests</h2><div class="box">${requestsHtml}</div><div class="box"><h3>\u{1F4B3} Payment</h3><button class="p" onclick="setCustomerTab('Bill')">Open Running Bill</button></div>` : ''}
    ${state.customerTab === 'Bill' ? `<h2>\u{1F4B3} Running Bill</h2>${billOrdersHtml}
      <div class="box bill-breakdown"><div class="bill-line"><span>Subtotal</span><span>${money(bill.subtotal)}</span></div><div class="bill-line"><span>Discount</span><span>${money(bill.discount)}</span></div>
      <div class="bill-line"><span>Tax</span><span>${money(bill.tax)}</span></div><div class="bill-line total"><span>Final total</span><span>${money(bill.total)}</span></div></div>${paymentPanel}` : ''}
    ${state.customerTab === 'Previous Bill' ? `<h2>\u{1F9FE} Previous Bill</h2>${previousBillsHtml}` : ''}</main>`);
  state.customerRenderedTab = state.customerTab;
  const mainTabsEl = document.querySelector('.main-tabs');
  if (mainTabsEl) mainTabsEl.scrollLeft = savedMainTabsScroll;
  const catTabsEl = document.querySelector('.category-tabs');
  if (catTabsEl) {
    catTabsEl.scrollLeft = savedCatTabsScroll;
    if (category && prevCategory !== activeCategory) {
      catTabsEl.querySelector('button.on')?.scrollIntoView({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    }
  }
  const noteEl = $('orderNote');
  if (noteEl && typeof savedOrderNote === 'string') {
    noteEl.value = savedOrderNote;
    if (orderNoteFocused) noteEl.focus();
  }
  if (prevTab === state.customerTab && (!category || prevCategory === activeCategory)) {
    window.scrollTo(savedScrollX, savedScrollY);
  } else if (prevTab === state.customerTab && category && prevCategory !== activeCategory && savedScrollY > 120) {
    window.scrollTo(0, 72);
  }
  if (state.customerTab === 'Bill' && currentPayment?.method === 'upi' &&
      currentPayment.status === 'pending' && paymentMatchesBill) {
    if (window.QRCode) {
      new QRCode($('customerUpiQr'), {
        text: upiPayUri(currentPayment),
        width: 224,
        height: 224,
        correctLevel: QRCode.CorrectLevel.H
      });
    } else {
      console.error('[Customer UPI QR] QR code library is unavailable.');
      $('customerUpiQr').textContent = 'QR code unavailable. Please contact the waiter.';
    }
  }
}


function setCustomerTab(tab) {
if (tab !== 'Track') state.customerJustPlaced = false; state.customerTab = tab; renderCustomer(); }

async function customerRequest(type) {
  try {
    const user = (await client.auth.getUser()).data.user;
    if (!user) return alert('Please login first.');

    const session = await ensureCustomerSession();

    const { error } = await client.from('service_requests').insert({
      restaurant_id: state.restaurant.id,
      table_id: state.tableId,
      session_id: session.id,
      assigned_waiter_id: session.assigned_waiter_id || null,
      request_type: type,
      status: 'pending',
      created_by: user.id
    });

    if (error) throw error;

    await loadCustomerData();
    renderCustomer();

  } catch (error) {
    alert(`Request failed: ${error.message}`);
  }
}

function changeCart(id, delta) {
  state.cart[id] = (state.cart[id] || 0) + delta;
  if (state.cart[id] <= 0) delete state.cart[id];
  saveCustomerCart();
  renderCustomer();
}

function currentCustomerPayment() {
  return state.payments.find(payment => payment.status === 'pending') ||
    state.payments.find(payment => payment.status === 'paid') || null;
}

function customerOrderStatus(status) {
  const normalized = String(status || '').toLowerCase();
  return {
    new: 'Order received',
    new_order: 'Order received',
    accepted: 'Waiter accepted your order',
    preparing: 'Your order is being prepared',
    ready: 'Your order is ready',
    served: 'Your order has been served',
    completed: 'Your order is complete',
    cancelled: 'Your order was cancelled'
  }[normalized] || String(status || 'Unknown');
}

function isValidUpiVpa(value) {
  const vpa = String(value || '').trim();
  return /^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9.-]{2,64}$/.test(vpa) &&
    !['restaurant@upi', 'example@upi', 'yourupi@provider'].includes(vpa.toLowerCase());
}

function safeHttpsUrl(value) {
  try {
    const url = new URL(String(value || ''));
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function restaurantUpiReady() {
  const settings = state.restaurant?.settings || {};
  return settings.upi_enabled === true &&
    isValidUpiVpa(settings.upi) &&
    String(settings.upi_payee_name || '').trim().length > 0;
}

function upiPayUri(payment) {
  const note = `Bill ${payment.payment_reference}`;
  const params = [
    ['pa', payment.upi_vpa],
    ['pn', payment.payee_name],
    ['am', Number(payment.amount).toFixed(2)],
    ['cu', 'INR'],
    ['tn', note]
  ];
  return `upi://pay?${params.map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&')}`;
}

async function requestCustomerPayment(method) {
  try {
    if (!['cash', 'upi'].includes(method)) throw new Error('Choose Cash or UPI.');
    if (state.paymentError) throw new Error('Online payment setup is unavailable. Please contact restaurant staff.');
    if (!state.customerSession || state.customerSession.open === false || state.customerSession.paid) {
      throw new Error('There is no open session to pay.');
    }
    if (state.payments.some(payment => payment.status === 'pending')) {
      throw new Error('A payment is already pending for this session.');
    }
    if (method === 'upi' && !restaurantUpiReady()) {
      throw new Error('UPI is disabled until the restaurant configures a valid UPI ID and payee name.');
    }

    const { error } = await customerClient.rpc('request_session_payment', {
      p_session_id: state.customerSession.id,
      p_method: method
    });
    if (error) throw error;

    await loadCustomerData();
    state.customerTab = 'Bill';
    renderCustomer();
  } catch (error) {
    alert(`Unable to request payment: ${error.message}`);
  }
}

async function copyPaymentUpiId(value) {
  try {
    await navigator.clipboard.writeText(value);
    alert('UPI ID copied.');
  } catch (error) {
    alert(`Unable to copy the UPI ID: ${error.message}`);
  }
}

function customerRegistration() {
  render(`<header><b>\u{1F37D}\u{FE0F} ${esc(restaurantName())}</b><span>\u{1FA91} Table ${esc(state.tableId)}</span></header><main class="auth-screen"><div class="box auth-card"><div class="auth-emblem">\u{1F37D}\u{FE0F}</div><h1>Welcome to ${esc(restaurantName())}</h1><p class="auth-subtitle">\u{1FA91} Table ${esc(state.tableId)} \u00B7 Enter your details to view the menu and order.</p><div class="auth-field"><label for="customerName">Your name</label><input id="customerName" placeholder="Enter your name" autocomplete="name"></div><div class="auth-field"><label for="customerPhone">Mobile number</label><input id="customerPhone" type="tel" placeholder="Enter mobile number" autocomplete="tel"></div><button class="p" onclick="customerLogin()">\u{1F4CB} View menu</button></div></main>`);
}

async function customerLogout() {
  if (customerAutoLogoutTimer) clearTimeout(customerAutoLogoutTimer);
  customerAutoLogoutTimer = null;
  customerAutoLogoutSessionId = null;
  clearCustomerCartStorage();
  state.cart = {};
  await unsubscribeCustomerRealtime();
  const { error } = await customerClient.auth.signOut();
  if (error) {
    alert(`Unable to log out customer session: ${error.message}`);
    return;
  }
  location.reload();
}

async function startCustomer() {
  client = customerClient;
  state.tableId = customerRoute();
  if (!state.tableId) { render(`<main><div class="box">Invalid table QR route.</div></main>`); return; }
  if (!client) { render(`<main><div class="box">Supabase is not configured. See README.md for setup.</div></main>`); return; }
  await ensureAnonCustomer();
  state.profile = await loadCustomerProfile();
  if (state.profile?.role && state.profile.role !== 'customer') {
    await customerClient.auth.signOut();
    render(`<main><div class="box n"><h1>Customer access unavailable</h1><p>The current authenticated profile is not a customer. Sign out of staff authentication from the staff route and try again.</p></div></main>`);
    return;
  }
  await loadCustomerData();
  if (!state.profile?.name || !state.profile?.phone) customerRegistration();
  else { renderCustomer(); subscribe(); }
}

async function staffLogin(role) {
  staffClient = staffClientForRole(role);
  client = staffClient;
  if (role === 'waiter') await unlockWaiterAudio();
  const usernameInput = $(`${role}Username`);
  const passwordInput = $(`${role}Password`);
  const username = usernameInput?.value.trim().toLowerCase() || '';
  const password = passwordInput?.value || '';
  if (!username || !password) return alert('Enter your username and password.');
  const { data: resolvedEmail, error: resolveError } = await client.rpc('resolve_staff_username', { p_username: username, p_role: role });
  console.info('[Dine Craft staff login]', { username, role, resolverErrorCode: resolveError?.code || null, resolverErrorMessage: resolveError?.message || null });
  if (resolveError) return alert(`Username lookup failed: ${resolveError.message}`);
  if (!resolvedEmail) return alert('Username is not mapped for this login.');
  const email = String(resolvedEmail).trim();
  if (!email) return alert('Username lookup returned an empty account.');
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  console.info('[Dine Craft staff auth]', { username, role, authErrorCode: error?.code || null, authErrorMessage: error?.message || null });
  if (error) return alert(`Authentication failed: ${error.message}`);
  if (!data?.user) return alert('Authentication succeeded without a user session. Please try again.');
  await showStaffDashboard(role, data.user);
}

async function showStaffDashboard(role, user, restoredSession = false) {
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('role,name')
    .eq('id', user.id)
    .maybeSingle();
  if (profileError) {
    render(`<main><div class="box"><h1>Profile access failed</h1><p>Authentication succeeded, but the staff profile could not be verified: ${esc(profileError.message)}</p><button onclick="staffLogout()">Sign out</button></div></main>`);
    return;
  }
  if (!profile) {
    render(`<main><div class="box"><h1>Profile unavailable</h1><p>This authenticated account has no readable staff profile.</p><button onclick="staffLogout()">Sign out</button></div></main>`);
    return;
  }
  if (profile.role !== role) {
    await client.auth.signOut();
    staffLoginView(role);
    alert(`This account is not authorized as ${role}.`);
    return;
  }

  state.profile = profile;
  if (role === 'admin') {
    await renderAdmin();
  } else {
    waiterPresenceActive = true;
    state.waiterPresenceError = null;
    try {
      await startWaiterHeartbeat(!restoredSession);
    } catch (error) {
      state.waiterPresenceError = error.message;
      console.error('[Waiter Presence Login]', error.message);
    }
    await renderWaiter();
  }
  await subscribeStaff(role);
  if (role === 'waiter') {
    await hydrateWaiterNotifications();
    scheduleStaffRefresh(role);
  }
}

function staffLoginView(role) {
  const title = role === 'admin' ? 'Admin' : 'Waiter';
  const icon = role === 'admin' ? '\u{1F37D}\u{FE0F}' : '\u{1F468}\u{200D}\u{1F373}';
  render(`<header><b>\u{1F37D}\u{FE0F} Dine Craft</b><span>${icon} ${title} Portal</span></header><main class="auth-screen"><div class="box auth-card"><div class="auth-emblem">${icon}</div><h1>${title} login</h1><p class="auth-subtitle">Sign in to access the Dine Craft ${title.toLowerCase()} workspace.</p>
    <div class="auth-field"><label for="${role}Username">Username</label><input id="${role}Username" placeholder="Username" autocapitalize="none" autocomplete="username"></div>
    <div class="auth-field"><label for="${role}Password">Password</label><input id="${role}Password" type="password" placeholder="Password" autocomplete="current-password"></div>
    <button class="p" onclick="staffLogin('${role}')">Log in</button></div></main>`);
}

async function acceptWaiterSession(sessionId) {
  try {
    const { data: { user } } = await client.auth.getUser();
    if (!user) throw new Error('Waiter login required.');
    const { data: presence, error: presenceError } = await client
      .from('waiter_presence')
      .select('status,last_seen')
      .eq('waiter_id', user.id)
      .maybeSingle();
    if (presenceError) throw presenceError;
    const presenceStatus = presenceStatusFromHeartbeat(presence, await getWaiterActiveSessionCount(user.id));
    const canAccept = ['available', 'busy'].includes(presenceStatus);
    if (!canAccept) {
      alert('Accept Table is unavailable because your presence is not available.');
      return;
    }
    const { data, error } = await client.rpc('accept_waiter_session', {
      p_session_id: sessionId
    });

    if (error) throw error;

    if (!data?.success) {
      alert(data?.message || 'This table was already accepted.');
    } else {
      stopWaiterSessionNotifications(sessionId);
      await updateWaiterPresence('busy');
      alert('Table accepted successfully.');
    }

    await renderWaiter();
  } catch (error) {
    alert(`Unable to accept table: ${error.message}`);
  }
}

function isBillableOrder(order) {
  return !['cancelled', 'void'].includes(String(order.status || '').toLowerCase());
}

function sessionBillableOrders(sessionId, orders = []) {
  return orders.filter(order => order.session_id === sessionId && isBillableOrder(order));
}

function sessionSubtotal(sessionId, orders = []) {
  return sessionBillableOrders(sessionId, orders).reduce((sum, order) =>
    sum + (order.order_items || []).reduce((orderSum, item) =>
      orderSum + Number(item.price || 0) * Number(item.quantity || 0), 0), 0);
}

function sessionBillSummary(session, orders = []) {
  const subtotal = sessionSubtotal(session?.id, orders);
  const discount = Number(session?.discount || 0);
  const tax = Number(session?.tax || 0);
  const recordedTotal = Number(session?.total || 0);
  const total = subtotal > 0
    ? Math.max(0, subtotal - discount + tax)
    : recordedTotal > 0 ? recordedTotal : Math.max(0, subtotal - discount + tax);
  return {
    subtotal,
    discount,
    tax,
    total
  };
}

function operationalSessionStatus(session, orders = [], requests = []) {
  if (!session) return 'Available';
  if (session.open === false || session.paid || String(session.payment_status || '').toLowerCase() === 'paid') {
    return session.paid || String(session.payment_status || '').toLowerCase() === 'paid' ? 'Paid / closed' : 'Closed unpaid';
  }
  const billRequestPending = requests.some(request =>
    request.session_id === session.id &&
    String(request.request_type || '').toLowerCase() === 'bill' &&
    String(request.status || '').toLowerCase() !== 'completed');
  if (billRequestPending) return 'Bill pending';
  const billableOrders = sessionBillableOrders(session.id, orders);
  if (billableOrders.length && billableOrders.every(order => String(order.status || '').toLowerCase() === 'served')) return 'Served';
  return session.assigned_waiter_id ? 'Occupied' : 'Waiting for waiter';
}

async function renderWaiter() {
  const user = (await client.auth.getUser()).data.user;
  if (!user) throw new Error('Waiter login required.');
  const { data: profile, error: profileError } = await client.from('profiles')
    .select('id,name')
    .eq('id', user.id)
    .maybeSingle();

  const { data: orders, error: ordersError } = await client.from('orders')
    .select('*, order_items(*), profiles:customer_id(name)')
    .eq('assigned_waiter_id', user.id)
    .order('created_at', { ascending: false });

  const { data: sessions, error: sessionsError } = await client.from('sessions')
    .select('*')
    .eq('assigned_waiter_id', user.id)
    .eq('open', true)
    .eq('paid', false)
    .order('created_at', { ascending: false });

  const { data: requests, error: requestsError } = await client.from('service_requests')
    .select('*')
    .or(`assigned_waiter_id.eq.${user.id},assigned_waiter_id.is.null`)
    .neq('status', 'completed')
    .order('created_at', { ascending: false });

  const { data: payments, error: paymentsError } = await client.from('payments')
    .select('id,payment_reference,session_id,table_id,customer_id,assigned_waiter_id,method,amount,status,upi_vpa,payee_name,confirmed_by,confirmed_at,created_at,updated_at,profiles:customer_id(name)')
    .eq('assigned_waiter_id', user.id)
    .in('status', ['pending', 'paid'])
    .order('created_at', { ascending: false });
  const uniqueWaiterPayments = Array.from(new Map((payments || []).map(p => [p.id, p])).values());
  state.waiterPayments = uniqueWaiterPayments.filter(p => p.status === 'pending');
  const waiterPaidPayments = uniqueWaiterPayments.filter(p => p.status === 'paid');

  const { data: availableSessions, error: availableSessionsError } = await client.from('sessions')
    .select('*')
    .is('assigned_waiter_id', null)
    .eq('open', true)
    .order('created_at', { ascending: false });

  const { data: restaurant, error: restaurantError } = await client.from('restaurants').select('id,name').eq('slug','dine-craft').maybeSingle();
  const { data: tables, error: tablesError } = restaurant
    ? await client.from('tables').select('*').eq('restaurant_id', restaurant.id).order('id')
    : { data: [], error: null };
  const { data: presence, error: presenceError } = await client.from('waiter_presence')
    .select('*')
    .eq('waiter_id', user.id)
    .maybeSingle();
  const { data: allWaiters, error: allWaitersError } = await client.from('profiles')
    .select('id,name')
    .eq('role', 'waiter');
  const { data: allOpenSessions, error: allSessionsError } = await client.from('sessions')
    .select('*')
    .eq('open', true)
    .order('created_at', { ascending: false });
  const presenceStatus = presenceStatusFromHeartbeat(presence, sessions?.length || 0);
  state.waiterPresence = presenceStatus;
  state.waiterSoundUserId = user.id;
  state.waiterSoundId = getWaiterSoundId(user.id);
  const loadErrors = [profileError, ordersError, sessionsError, requestsError, availableSessionsError, restaurantError, tablesError, presenceError, allWaitersError, allSessionsError].filter(Boolean);

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayOrders = (orders || []).filter(order => new Date(order.created_at) >= todayStart);
  const completedToday = todayOrders.filter(order => String(order.status).toLowerCase() === 'served');
  const activeRequests = (requests || []).filter(request => String(request.status).toLowerCase() !== 'completed');
  const activeOrders = (orders || []).filter(order => !['served', 'cancelled', 'completed'].includes(String(order.status).toLowerCase()));

  const NEXT = ['Accepted','Preparing','Ready','Served'];
  const nextStatus = status => ({
    new:'Accepted',
    new_order:'Accepted',
    accepted:'Preparing',
    preparing:'Ready',
    ready:'Served'
  }[String(status).toLowerCase()] || null);

  const waiterTabs = ['Overview', 'Dining Tables', 'Orders', 'Service Requests', 'Billing', 'My Profile'];
  if (!waiterTabs.includes(state.waiterTab)) state.waiterTab = 'Overview';
  const waiterTabIcon = {
    Overview: '\u{1F4CA}',
    'Dining Tables': '\u{1FA91}',
    Orders: '\u{1F37D}\u{FE0F}',
    'Service Requests': '\u{1F514}',
    Billing: '\u{1F4B3}',
    'My Profile': '\u{1F468}\u{200D}\u{1F373}'
  };
  const waiterBadges = {
    'Dining Tables': (availableSessions || []).length,
    Orders: activeOrders.length,
    'Service Requests': activeRequests.length,
    Billing: (state.waiterPayments || []).length
  };
  const completedOrders = (orders || []).filter(order => ['served', 'cancelled', 'completed'].includes(String(order.status).toLowerCase()));

  const activeSound = WAITER_SOUND_OPTIONS.find(opt => opt.id === state.waiterSoundId) || WAITER_SOUND_OPTIONS[0];
  const profileSummaryHtml = `<section class="staff-profile box">
    <div class="staff-avatar">${esc((profile?.name || 'W').split(/\s+/).map(p => p[0]).join('').slice(0,2).toUpperCase())}</div>
    <div><h2>${esc(profile?.name || 'Waiter')}</h2><small>Waiter ID: ${esc(String(user.id).slice(0,8))} \u00B7 Sound alerts: ${state.waiterMuted ? 'Muted' : state.waiterAudioStatus === 'ready' ? 'Active' : state.waiterAudioStatus === 'unavailable' ? 'Unavailable' : 'Click Enable sound in top bar'} \u00B7 Tone: ${esc(activeSound.name)}</small></div>
  </section>`;

  const waiterSoundSelectorHtml = `<section class="box sound-selector-card">
    <div class="section-header" style="margin-top:0">
      <div><h2>\u{1F514} Notification Sound</h2><small>Saved for ${esc(profile?.name || 'your account')} \u00B7 Preview plays even while muted.</small></div>
      <span class="status-pill ok">Active: ${esc(activeSound.name)}</span>
    </div>
    <div class="sound-selector-grid">${WAITER_SOUND_OPTIONS.map(opt => {
      const isSelected = opt.id === state.waiterSoundId;
      return `<div class="sound-option-card ${isSelected ? 'selected' : ''}">
        <div class="sound-option-head">
          <b>${esc(opt.name)}</b>
          ${isSelected ? '<span class="status-pill ok">\u2705 Selected</span>' : opt.isDefault ? '<span class="status-pill">Default</span>' : ''}
        </div>
        <div class="sound-option-desc">${esc(opt.description)}</div>
        <div class="sound-option-actions">
          <button type="button" onclick="previewWaiterNotificationSound('${opt.id}')">\u{1F50A} Preview</button>
          <button type="button" class="${isSelected ? '' : 'p'}" onclick="selectWaiterNotificationSound('${opt.id}')" ${isSelected ? 'disabled' : ''}>${isSelected ? 'Selected' : 'Select'}</button>
        </div>
      </div>`;
    }).join('')}</div>
  </section>`;

  const statsGridHtml = `<section class="stats-grid">
    <div class="box"><small>Active tables</small><h2>${sessions?.length || 0}</h2></div>
    <div class="box"><small>Active orders</small><h2>${activeOrders.length}</h2></div>
    <div class="box"><small>Orders today</small><h2>${todayOrders.length}</h2></div>
    <div class="box"><small>Completed today</small><h2>${completedToday.length}</h2></div>
    <div class="box"><small>Active requests</small><h2>${activeRequests.length}</h2></div>
  </section>`;

  const floorTablesHtml = `<div class="dining-hall-layout">
    <div class="floor-heading"><div><span class="eyebrow">Dining hall</span><h2>Live table map</h2></div><div class="floor-legend"><span><i class="dot available"></i>Available</span><span><i class="dot waiting"></i>Waiting</span><span><i class="dot occupied"></i>Assigned</span></div></div>
    <div class="table-overview">${(tables || []).map(table => {
    const session = (allOpenSessions || []).find(item => item.table_id === table.id);
    const status = operationalSessionStatus(session, orders || [], requests || []);
    const statusSlug = String(status).toLowerCase().replace(/[^a-z]+/g, '');
    const assignedName = session?.assigned_waiter_id === user.id
      ? (profile?.name || 'Assigned to you')
      : (session?.assigned_waiter_id
        ? (allWaiters || []).find(waiter => waiter.id === session.assigned_waiter_id)?.name || 'Assigned waiter'
        : '');
    return `<div class="box table-card ${!session ? 'available' : session.assigned_waiter_id ? 'assigned' : 'waiting'}"><b>\u{1FA91} ${esc(table.name || table.id)}</b><span class="status-pill ${statusSlug === 'available' ? 'available' : statusSlug === 'waitingforwaiter' ? 'waiting' : statusSlug === 'billpending' ? 'pending' : statusSlug === 'served' ? 'served' : 'occupied'}">${esc(status)}</span>${assignedName ? `<small>\u{1F468}\u{200D}\u{1F373} ${esc(assignedName)}</small>` : '<small>Open for seating</small>'}</div>`;
  }).join('') || '<p>No tables found.</p>'}</div></div>`;

  const availableTablesHtml = `<div class="cards-grid">${(availableSessions || []).map(session => `
    <div class="box">
      <div class="row"><b>\u{1FA91} Table ${esc(session.table_id)}</b><span class="status-pill waiting">${esc(operationalSessionStatus(session, orders || [], requests || []))}</span></div>
      ${presenceStatus !== 'offline'
        ? `<button class="p" onclick="acceptWaiterSession('${session.id}')">\u2705 Accept Table</button>`
        : '<button disabled>Accept Table (presence unavailable)</button>'}
    </div>
  `).join('') || '<div class="box"><p>No available tables.</p></div>'}</div>`;

  const assignedTablesHtml = `<div class="cards-grid">${(sessions || []).map(session => {
    const sessionOrders = sessionBillableOrders(session.id, orders || []);
    const customer = sessionOrders.find(order => order.profiles?.name)?.profiles?.name;
    const bill = sessionBillSummary(session, orders || []);
    return `<div class="box"><div class="row"><b>\u{1FA91} Table ${esc(session.table_id)}</b><span class="status-pill occupied">${esc(operationalSessionStatus(session, orders || [], requests || []))}</span></div>
      ${customer ? `<p>Customer: <b>${esc(customer)}</b></p>` : ''}
      <p><small>Billable orders: ${sessionOrders.length} \u00B7 Subtotal: ${money(bill.subtotal)} \u00B7 Discount: ${money(bill.discount)} \u00B7 Tax: ${money(bill.tax)}</small><br><b>Total: <span class="money-val">${money(bill.total)}</span></b></p>
      ${sessionOrders.map(order => `<div class="row"><span>Order ${esc(String(order.id).slice(0,8))} \u00B7 <span class="status-pill ${esc(String(order.status || '').toLowerCase())}">${esc(order.status)}</span></span><span class="money-val">${money((order.order_items || []).reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0))}</span></div>`).join('')}
      </div>`;
  }).join('') || '<div class="box"><p>No active assigned tables.</p></div>'}</div>`;

  const pendingPaymentsHtml = paymentsError
    ? '<div class="box n">Payment requests are unavailable. Apply the reviewed payment migration and reload.</div>'
    : `<div class="cards-grid">${(state.waiterPayments || []).map(payment => `<div class="box">
        <div class="row"><b>${esc(payment.payment_reference)}</b><span class="status-pill pending">${esc(payment.status)}</span></div>
        <p>Customer: ${esc(payment.profiles?.name || 'Name unavailable')} \u00B7 Table ${esc(payment.table_id)}</p>
        <p>Session ${esc(String(payment.session_id).slice(0,8))} \u00B7 ${esc(payment.method.toUpperCase())} \u00B7 <b class="money-val">${money(payment.amount)}</b></p>
        <p><small>Requested: ${esc(payment.created_at || '')}</small></p>
        <div class="btn-group"><button class="p" onclick="waiterConfirmPayment('${payment.id}')">\u2705 ${payment.method === 'cash' ? 'Confirm Cash Received' : 'Confirm UPI Payment Received'}</button>
        <button onclick="waiterCancelPayment('${payment.id}')">Cancel Pending Request</button></div>
      </div>`).join('') || '<div class="box"><p>No pending payments.</p></div>'}</div>`;

  const isSameLocalDay = iso => {
    if (!iso) return false;
    const dt = new Date(iso);
    return Number.isFinite(dt.getTime()) &&
      dt.getFullYear() === todayStart.getFullYear() &&
      dt.getMonth() === todayStart.getMonth() &&
      dt.getDate() === todayStart.getDate();
  };
  const todayPaidPayments = waiterPaidPayments.filter(p => isSameLocalDay(p.confirmed_at || p.created_at));
  const earlierPaidPayments = waiterPaidPayments.filter(p => !isSameLocalDay(p.confirmed_at || p.created_at));
  const renderWaiterPaidCards = list => `<div class="cards-grid">${list.map(payment => `<div class="box">
    <div class="row"><b>${esc(payment.payment_reference)}</b><span class="status-pill paid">\u2705 paid</span></div>
    <p>Customer: ${esc(payment.profiles?.name || 'Name unavailable')} \u00B7 \u{1FA91} Table ${esc(payment.table_id)}</p>
    <p>Session ${esc(String(payment.session_id).slice(0,8))} \u00B7 ${esc(String(payment.method || '').toUpperCase())} \u00B7 <b class="money-val">${money(payment.amount)}</b></p>
    <p><small>Confirmed: ${esc(payment.confirmed_at ? new Date(payment.confirmed_at).toLocaleString() : (payment.created_at || ''))}</small></p>
  </div>`).join('')}</div>`;
  const waiterPaidHistoryHtml = paymentsError
    ? ''
    : !waiterPaidPayments.length
      ? '<div class="box"><p>No paid payment history yet.</p></div>'
      : `${todayPaidPayments.length ? `<div class="section-header"><h3>\u{1F4C5} Today's Paid Payments</h3><span class="history-group-badge today">${todayPaidPayments.length} today</span></div>${renderWaiterPaidCards(todayPaidPayments)}` : ''}
         ${earlierPaidPayments.length ? `<div class="section-header"><h3>\u{1F5C2}\u{FE0F} Earlier Paid Payments</h3><span class="history-group-badge">${earlierPaidPayments.length} earlier</span></div>${renderWaiterPaidCards(earlierPaidPayments)}` : ''}`;

  const requestsListHtml = `<div class="box">${(requests || []).map(request => {
    const next = request.status === 'pending' ? 'accepted' : request.status === 'accepted' ? 'completed' : null;
    const requestSession = (allOpenSessions || []).find(session => session.id === request.session_id);
    const canUpdate = request.assigned_waiter_id === user.id;
    return `<div class="row"><span>\u{1FA91} Table ${esc(request.table_id)}: <b>${esc(request.request_type)}</b> <span class="status-pill ${esc(String(request.status || '').toLowerCase())}">${esc(request.status)}</span></span>
      ${canUpdate && next ? `<button class="p" onclick="waiterUpdateRequest('${request.id}','${next}')">${next === 'accepted' ? 'Acknowledge' : '\u2705 Complete request'}</button>` : !request.assigned_waiter_id && requestSession ? `<button class="p" onclick="acceptWaiterSession('${requestSession.id}')">Accept table</button>` : ''}
    </div>`;
  }).join('') || '<p>No active requests.</p>'}</div>`;

  const activeOrdersHtml = `<div class="cards-grid">${activeOrders.map(order => {
    const next = nextStatus(order.status);
    return `<div class="box">
      <div class="row"><b>\u{1FA91} Table ${esc(order.table_id)} \u00B7 #${esc(String(order.id).slice(0,8))}</b><span class="status-pill ${esc(String(order.status || '').toLowerCase())}">${esc(order.status)}</span></div>
      ${order.profiles?.name ? `<p>Customer: <b>${esc(order.profiles.name)}</b></p>` : ''}
      <p>${(order.order_items || []).map(i => `${i.quantity} \u00D7 ${esc(i.name)}`).join('<br>') || 'No items'}</p>
      <p><small>${esc(order.notes || 'No instructions')}</small></p>
      ${next ? `<button class="p" onclick="waiterUpdateOrder('${order.id}','${next}')">${NEXT.includes(next) ? ({Accepted:'Accept order',Preparing:'Start preparing',Ready:'Mark ready',Served:'Mark served'}[next]) : next}</button>` : ''}
    </div>`;
  }).join('') || '<div class="box"><p>No active orders.</p></div>'}</div>`;

  const completedOrdersHtml = `<div class="cards-grid">${completedOrders.map(order => `<div class="box"><div class="row"><b>Table ${esc(order.table_id)} \u00B7 Order ${esc(String(order.id).slice(0,8))}</b><span class="status-pill ${esc(String(order.status || '').toLowerCase())}">${esc(order.status)}</span></div><small>${esc(order.updated_at || order.created_at)}</small></div>`).join('') || '<div class="box"><p>No completed work yet.</p></div>'}</div>`;

  let pageContent = '';
  if (state.waiterTab === 'Overview') {
    pageContent = `${statsGridHtml}
      <div class="section-header"><h2>\u{1F6CE}\u{FE0F} Shift snapshot</h2></div>
      <div class="cards-grid">
        <div class="box"><div class="row"><b>\u{1FA91} Available tables</b><span class="status-pill ${(availableSessions || []).length ? 'waiting' : 'ok'}">${(availableSessions || []).length}</span></div><p><small>Unassigned open tables ready to accept.</small></p><button onclick="waiterSetTab('Dining Tables')">Open Dining Tables</button></div>
        <div class="box"><div class="row"><b>\u{1F37D}\u{FE0F} Pending orders</b><span class="status-pill ${activeOrders.length ? 'warn' : 'ok'}">${activeOrders.length}</span></div><p><small>Orders awaiting preparation or service.</small></p><button onclick="waiterSetTab('Orders')">Open Orders</button></div>
        <div class="box"><div class="row"><b>\u{1F514} Service requests</b><span class="status-pill ${activeRequests.length ? 'warn' : 'ok'}">${activeRequests.length}</span></div><p><small>Guest calls for water, bill, or assistance.</small></p><button onclick="waiterSetTab('Service Requests')">Open Requests</button></div>
        <div class="box"><div class="row"><b>\u{1F4B3} Pending payments</b><span class="status-pill ${(state.waiterPayments || []).length ? 'pending' : 'ok'}">${(state.waiterPayments || []).length}</span></div><p><small>Cash and UPI payment confirmations awaiting review.</small></p><button onclick="waiterSetTab('Billing')">Open Billing</button></div>
      </div>`;
  } else if (state.waiterTab === 'Dining Tables') {
    pageContent = `${floorTablesHtml}
      <div class="section-header"><h2>\u{1F6CE}\u{FE0F} Available tables</h2></div>${availableTablesHtml}
      <div class="section-header"><h2>\u{1F4CB} My assigned tables</h2></div>${assignedTablesHtml}`;
  } else if (state.waiterTab === 'Orders') {
    pageContent = `<div class="section-header"><h2>\u{1F37D}\u{FE0F} Active orders</h2></div>${activeOrdersHtml}
      <div class="section-header"><h2>\u2705 Completed work</h2></div>${completedOrdersHtml}`;
  } else if (state.waiterTab === 'Service Requests') {
    pageContent = `<div class="section-header"><h2>\u{1F514} Incoming service requests</h2></div>${requestsListHtml}`;
  } else if (state.waiterTab === 'Billing') {
    pageContent = `<div class="section-header"><h2>\u{1F4B3} Pending payments</h2></div>${pendingPaymentsHtml}
      <div class="section-header"><h2>\u{1F9FE} Active table bills</h2></div>${assignedTablesHtml}
      <div class="section-header"><h2>\u2705 Paid Payment History</h2><small>Persisted across logins</small></div>${waiterPaidHistoryHtml}
      <div class="section-header"><h2>\u{1F37D}\u{FE0F} Served order history</h2><small>Persisted across logins</small></div>${completedOrdersHtml}`;
  } else if (state.waiterTab === 'My Profile') {
    pageContent = `${profileSummaryHtml}${waiterSoundSelectorHtml}${statsGridHtml}`;
  }

  render(`<div class="saas-shell">
    <aside class="saas-sidebar">
      <div class="saas-brand">
        <div class="saas-brand-icon">\u{1F468}\u{200D}\u{1F373}</div>
        <div class="saas-brand-text"><b>Dine Craft</b><small>Waiter Workspace</small></div>
      </div>
      <nav class="saas-nav" aria-label="Waiter navigation">
        ${waiterTabs.map(tab => `<button class="saas-nav-btn ${state.waiterTab === tab ? 'active' : ''}" onclick="waiterSetTab('${tab}')"><span>${waiterTabIcon[tab] || ''} ${tab}</span>${waiterBadges[tab] ? `<span class="nav-badge">${waiterBadges[tab]}</span>` : ''}</button>`).join('')}
      </nav>
      <div class="saas-sidebar-footer">
        <button onclick="staffLogout()">Log out</button>
      </div>
    </aside>
    <div class="saas-workspace">
      <div class="saas-topbar">
        <div class="saas-topbar-title"><h1>${waiterTabIcon[state.waiterTab] || ''} ${esc(state.waiterTab)}</h1><small>${esc(profile?.name || 'Waiter')}</small></div>
        <div class="saas-topbar-meta waiter-control-strip">
          <span class="presence-status ${esc(presenceStatus)}">${esc(presenceStatus)}</span>
          <div class="segmented-group" role="group" aria-label="Waiter availability">
            <button onclick="setWaiterAvailability('available')" ${presenceStatus === 'available' ? 'class="p"' : ''}>Available</button>
            <button onclick="setWaiterAvailability('busy')" ${presenceStatus === 'busy' ? 'class="p"' : ''}>Busy</button>
            <button onclick="setWaiterAvailability('offline')" ${presenceStatus === 'offline' ? 'class="p"' : ''}>Offline</button>
          </div>
          <button onclick="toggleWaiterMute()">${state.waiterAudioStatus !== 'ready' ? '\u{1F514} Enable sound' : state.waiterMuted ? '\u{1F507} Unmute' : '\u{1F50A} Mute'}</button>
          <span class="realtime-status" id="waiterRealtimeStatus" title="Realtime alert subscription">${esc(state.waiterRealtimeStatus)}</span>
        </div>
      </div>
      <main class="saas-content">
        ${loadErrors.length ? `<div class="box n">Some waiter data could not be loaded: ${esc(loadErrors.map(error => error.message).join('; '))}</div>` : ''}
        ${state.waiterPresenceError ? `<div class="box n">Availability update failed: ${esc(state.waiterPresenceError)}</div>` : ''}
        ${state.waiterNotifications.length ? `<section class="notification-list">${state.waiterNotifications.map(note => `<div class="box notification-item"><b>\u{1F514} ${esc(note.title)}</b><br><small>${esc(note.message)}</small></div>`).join('')}</section>` : ''}
        ${pageContent}
      </main>
    </div>
  </div>`);
}

async function waiterSetTab(tab) { state.waiterTab = tab; await renderWaiter(); }


async function waiterUpdateOrder(id, status) {
  const { data: { user } } = await client.auth.getUser();
  if (!user) return alert('Waiter login required.');
  const { data: order, error: orderError } = await client
    .from('orders')
    .select('id,assigned_waiter_id')
    .eq('id', id)
    .maybeSingle();
  if (orderError) return alert(orderError.message);
  if (!order || order.assigned_waiter_id !== user.id) {
    return alert('This order is not assigned to you.');
  }
  const { error } = await client.from('orders').update({ status }).eq('id', id);
  if (error) return alert(error.message);
  await renderWaiter();
}

async function waiterUpdateRequest(id, status) {
  const { data: { user } } = await client.auth.getUser();
  if (!user) return alert('Waiter login required.');
  const { data: request, error: requestError } = await client
    .from('service_requests')
    .select('id,assigned_waiter_id')
    .eq('id', id)
    .maybeSingle();
  if (requestError) return alert(requestError.message);
  if (!request || request.assigned_waiter_id !== user.id) {
    return alert('This service request is not assigned to you.');
  }
  const { error } = await client.from('service_requests').update({ status }).eq('id', id);
  if (error) return alert(error.message);
  await renderWaiter();
}

async function waiterConfirmPayment(paymentId) {
  try {
    const payment = state.waiterPayments.find(item => item.id === paymentId);
    if (!payment || payment.status !== 'pending') throw new Error('Pending payment not found.');
    const verificationMessage = payment.method === 'cash'
      ? 'Confirm only after physically receiving the cash from the customer.'
      : 'Confirm only after independently verifying the payment in the restaurant bank/UPI app.';
    if (!confirm(`${verificationMessage}\n\nConfirm ${payment.method.toUpperCase()} payment of ${money(payment.amount)} for table ${payment.table_id}?`)) return;
    const { error } = await client.rpc('confirm_session_payment', { p_payment_id: paymentId });
    if (error) throw error;
    await renderWaiter();
  } catch (error) {
    alert(`Unable to confirm payment: ${error.message}`);
  }
}

async function waiterCancelPayment(paymentId) {
  try {
    if (!confirm('Cancel this pending request only if the restaurant has not received payment.')) return;
    const { error } = await client.rpc('cancel_session_payment', { p_payment_id: paymentId });
    if (error) throw error;
    await renderWaiter();
  } catch (error) {
    alert(`Unable to cancel payment request: ${error.message}`);
  }
}

async function loadAdminData() {
  const restaurantResult = await client.from('restaurants').select('*').eq('slug', 'dine-craft').maybeSingle();
  const restaurant = restaurantResult.data || null;
  const restaurantId = restaurant?.id;
  const [tablesResult, menuResult, ordersResult, waitersResult, customersResult, presenceResult, paymentsResult] = await Promise.all([
    restaurantId ? client.from('tables').select('*').eq('restaurant_id', restaurantId).order('id') : { data: [] },
    restaurantId ? client.from('menu_items').select('*').eq('restaurant_id', restaurantId).order('category').order('name') : { data: [] },
    client.from('orders').select('*, order_items(*), profiles:customer_id(name,phone)').order('created_at', { ascending: false }),
    client.from('profiles').select('id,name,phone,role').eq('role', 'waiter'),
    client.from('profiles').select('id,name,phone,role').eq('role', 'customer'),
    client.from('waiter_presence').select('*'),
    client.from('payments').select('*').order('created_at', { ascending: false })
  ]);
  let sessionsResult;
  let requestsResult;
  try {
    sessionsResult = await client.from('sessions').select('*').order('created_at', { ascending: false });
  } catch {
    sessionsResult = { data: [], error: { message: 'sessions table unavailable' } };
  }
  try {
    requestsResult = await client.from('service_requests').select('*').order('created_at', { ascending: false });
  } catch {
    requestsResult = { data: [], error: { message: 'service_requests table unavailable' } };
  }
  console.log("[Admin waiter diagnostic]", {
    currentUser: (await client.auth.getUser()).data.user?.id,
    waiterData: waitersResult.data,
    waiterError: waitersResult.error,
    presenceData: presenceResult.data,
    presenceError: presenceResult.error,
    customerRoleCheck: await client.rpc("has_role", { required: "admin" })
  });

  state.adminData = {
    restaurant,
    tables: tablesResult.data || [],
    menu: menuResult.data || [],
    orders: ordersResult.data || [],
    waiters: waitersResult.data || [],
    customers: customersResult.data || [],
    presence: presenceResult.data || [],
    sessions: sessionsResult.data || [],
    requests: requestsResult.data || [],
    payments: paymentsResult.data || [],
    paymentError: paymentsResult.error || null,
    errors: [restaurantResult.error, tablesResult.error, menuResult.error, ordersResult.error, waitersResult.error, customersResult.error, presenceResult.error, sessionsResult.error, requestsResult.error].filter(Boolean)
  };
}

function adminMoney(lines = []) {
  return money(lines.reduce((sum, line) => sum + Number(line.price || 0) * Number(line.quantity || 0), 0));
}

function activeAdminSessions(d) {
  return (d.sessions || []).filter(session =>
    session.open === true &&
    session.paid !== true &&
    String(session.status || '').toLowerCase() !== 'closed');
}

function adminDuplicateActiveSessions(d) {
  const byTable = new Map();
  activeAdminSessions(d).forEach(session => {
    const key = String(session.table_id);
    if (!byTable.has(key)) byTable.set(key, []);
    byTable.get(key).push(session);
  });
  return byTable;
}

function adminWaiterName(d, waiterId) {
  return d.waiters.find(waiter => waiter.id === waiterId)?.name ||
    d.waiters.find(waiter => waiter.id === waiterId)?.phone ||
    'Waiter';
}

function adminTableCustomer(d, tableSessions) {
  for (const session of tableSessions || []) {
    const order = d.orders.find(item => item.session_id === session.id && item.profiles);
    if (order?.profiles?.name) return order.profiles.name;
    const customer = d.customers?.find(item => item.id === session.customer_id);
    if (customer?.name) return customer.name;
  }
  return '';
}

function adminTableDetail(d, tableId) {
  const table = d.tables.find(item => item.id === tableId);
  if (!table) return '<div class="box">Table not found.</div>';
  const sessionsByTable = adminDuplicateActiveSessions(d).get(String(tableId)) || [];
  const history = d.sessions.filter(session => String(session.table_id) === String(tableId));
  const customer = adminTableCustomer(d, sessionsByTable);
  const activeOrders = d.orders.filter(order =>
    String(order.table_id) === String(tableId) &&
    sessionsByTable.some(session => session.id === order.session_id));
  const bill = sessionsByTable.map(session => sessionBillSummary(session, d.orders))
    .reduce((sum, billRow) => ({
      subtotal: sum.subtotal + billRow.subtotal,
      discount: sum.discount + billRow.discount,
      tax: sum.tax + billRow.tax,
      total: sum.total + billRow.total
    }), { subtotal: 0, discount: 0, tax: 0, total: 0 });
  const duplicateWarning = sessionsByTable.length > 1
    ? `<div class="duplicate-warning">Duplicate active sessions detected: ${sessionsByTable.length} open sessions for this table.</div>`
    : '';

  return `<section class="table-detail-panel">
    <div class="detail-heading"><div><span class="eyebrow">Table detail</span><h2>${esc(table.name || table.id)}</h2></div><button onclick="adminCloseTableDetail()">Close</button></div>
    ${duplicateWarning}
    ${sessionsByTable.length ? sessionsByTable.map(session => {
      const waiterName = session.assigned_waiter_id ? adminWaiterName(d, session.assigned_waiter_id) : 'Unassigned';
      const payment = d.payments.find(item => item.session_id === session.id);
      const sessionOrders = d.orders.filter(order => order.session_id === session.id);
      return `<div class="detail-session">
        <div class="detail-status-row"><b>Active session ${esc(String(session.id).slice(0,8))}</b><span>${esc(payment?.status || session.payment_status || 'open')}</span></div>
        <p><b>Customer:</b> ${esc(customer || 'Name unavailable')}</p>
        <p><b>Assigned waiter:</b> ${esc(waiterName)}</p>
        <div class="detail-orders">${sessionOrders.map(order => `<div class="detail-order"><span>Order ${esc(String(order.id).slice(0,8))}</span><b>${esc(order.status)}</b></div>`).join('') || '<p>No orders.</p>'}</div>
        ${(() => {
          const summary = sessionBillSummary(session, d.orders);
          return `<div class="detail-bill"><span>Subtotal ${money(summary.subtotal)}</span><span>Discount ${money(summary.discount)}</span><span>Tax ${money(summary.tax)}</span><b>Total ${money(summary.total)}</b></div>`;
        })()}
      </div>`;
    }).join('') : `<div class="detail-session"><p>This table has no active session.</p></div>`}
    <h3>Session history</h3>
    ${history.filter(session => !sessionsByTable.includes(session)).map(session => {
      const summary = sessionBillSummary(session, d.orders);
      return `<div class="history-row"><span>Session ${esc(String(session.id).slice(0,8))}</span><span>${esc(session.status || (session.paid ? 'paid' : 'closed'))}</span><b>${money(summary.total)}</b></div>`;
    }).join('') || '<p>No historical sessions.</p>'}
  </section>`;
}

function adminOrderCards(orders) {
  return orders.map(order => `<div class="box"><div class="row"><b>Table ${esc(order.table_id)}, ${esc(String(order.id).slice(0,8))}</b><span class="on">${esc(order.status)}</span></div>
    ${(order.order_items || []).map(line => `${line.quantity} \u00D7 ${esc(line.name)}`).join('<br>') || 'No items'}
    <p><small>${esc(order.notes || 'No instructions')}. ${adminMoney(order.order_items || [])}. ${esc(order.created_at || '')}</small></p></div>`).join('');
}

async function renderAdmin() {
  await loadAdminData();
  const d = state.adminData;
  const tabs = ['Overview','Dining Tables','Orders','Menu','Tables & QR','Waiters','Customers','Billing','Settings'];
  if (!tabs.includes(state.adminTab)) state.adminTab = 'Overview';

  const openSessions = activeAdminSessions(d);
  const sessionsByTable = adminDuplicateActiveSessions(d);
  const unassigned = openSessions.filter(session => !session.assigned_waiter_id);
  const occupiedTableIds = new Set(sessionsByTable.keys());
  const availableTables = d.tables.filter(table => !occupiedTableIds.has(String(table.id)));
  const activeOrders = d.orders.filter(order => !['served','cancelled','completed','void'].includes(String(order.status).toLowerCase()));
  const completedOrders = d.orders.filter(order => String(order.status).toLowerCase() === 'served');
  const completedSessions = d.sessions.filter(session =>
    session.open === false || session.paid === true || String(session.status).toLowerCase() === 'closed');
  const pendingPayments = d.payments.filter(payment => payment.status === 'pending');

  const floorSectionHtml = `<section class="dining-hall-layout">
    <div class="floor-heading"><div><span class="eyebrow">Dining hall</span><h2>Floor overview</h2></div><div class="floor-legend"><span><i class="dot available"></i>Available</span><span><i class="dot occupied"></i>Occupied</span><span><i class="dot preparing"></i>Preparing</span></div></div>
    <div class="floor-grid">${d.tables.map((table, index) => {
      const tableSessions = sessionsByTable.get(String(table.id)) || [];
      const isOccupied = tableSessions.length > 0;
      const tableOrders = d.orders.filter(order =>
        String(order.table_id) === String(table.id) &&
        tableSessions.some(session => session.id === order.session_id) &&
        !['served','cancelled','completed','void'].includes(String(order.status).toLowerCase()));
      const preparing = tableOrders.some(order => String(order.status).toLowerCase() === 'preparing');
      const customer = adminTableCustomer(d, tableSessions);
      const waiterNames = [...new Set(tableSessions.map(session => session.assigned_waiter_id ? adminWaiterName(d, session.assigned_waiter_id) : 'Unassigned'))];
      const bill = tableSessions.reduce((sum, session) => sum + sessionBillSummary(session, d.orders).total, 0);
      const statusClass = !isOccupied ? 'available' : preparing ? 'preparing' : 'occupied';
      return `<button class="floor-table ${statusClass}" onclick="adminSelectTable('${esc(table.id)}')">
        <span class="table-index">${String(index + 1).padStart(2,'0')}</span>
        <strong>${esc(table.name || table.id)}</strong>
        <span class="floor-status">${isOccupied ? (preparing ? 'Preparing' : 'Occupied') : 'Available'}</span>
        ${isOccupied ? `<small>${esc(customer || 'Customer name unavailable')}</small><small>${esc(waiterNames.join(', '))}</small><small>${tableOrders.length} active order${tableOrders.length === 1 ? '' : 's'} \u00B7 ${money(bill)}</small>` : '<small>Ready for guests</small>'}
        ${tableSessions.length > 1 ? `<em>${tableSessions.length} sessions</em>` : ''}
      </button>`;
    }).join('') || '<p>No physical tables configured.</p>'}</div>
  </section>`;

  const liveRequestsHtml = `<div class="section-header"><h2>\u{1F514} Live service requests</h2></div><div class="box">${d.requests.length ? d.requests.map(request => `<div class="row"><span>\u{1FA91} Table ${esc(request.table_id)}: <b>${esc(request.request_type)}</b></span><span class="status-pill ${esc(String(request.status || '').toLowerCase())}">${esc(request.status)}</span></div>`).join('') : '<p>None pending.</p>'}</div>`;

  let content = '';

  if (state.adminTab === 'Overview') {
    content = `<section class="admin-metrics">
      <div class="metric-card"><span>Total physical tables</span><b>${d.tables.length}</b></div>
      <div class="metric-card occupied"><span>Occupied tables</span><b>${occupiedTableIds.size}</b></div>
      <div class="metric-card available"><span>Available tables</span><b>${availableTables.length}</b></div>
      <div class="metric-card"><span>Active sessions</span><b>${openSessions.length}</b></div>
      <div class="metric-card"><span>Active orders</span><b>${activeOrders.length}</b></div>
      <div class="metric-card"><span>Completed orders</span><b>${completedOrders.length}</b></div>
      <div class="metric-card"><span>Completed sessions</span><b>${completedSessions.length}</b></div>
      <div class="metric-card pending"><span>Pending payments</span><b>${pendingPayments.length}</b></div>
    </section>
    ${openSessions.length !== occupiedTableIds.size ? `<div class="duplicate-warning">Duplicate active sessions detected. Active sessions: ${openSessions.length}; occupied physical tables: ${occupiedTableIds.size}; unassigned sessions: ${unassigned.length}.</div>` : ''}
    <div class="cards-grid">
      <div class="box"><div class="row"><b>\u{1FA91} Dining hall status</b><span class="status-pill ok">${occupiedTableIds.size}/${d.tables.length} occupied</span></div><p><small>Inspect live table sessions, assign waiters, or view open bills.</small></p><button onclick="adminSetTab('Dining Tables')">Open Dining Tables</button></div>
      <div class="box"><div class="row"><b>\u{1F37D}\u{FE0F} Live orders queue</b><span class="status-pill ${activeOrders.length ? 'warn' : 'ok'}">${activeOrders.length} active</span></div><p><small>Track incoming, preparing, served, and completed orders.</small></p><button onclick="adminSetTab('Orders')">Open Orders</button></div>
      <div class="box"><div class="row"><b>\u{1F4B3} Billing & payments</b><span class="status-pill ${pendingPayments.length ? 'pending' : 'ok'}">${pendingPayments.length} pending</span></div><p><small>Review daily collections, invoices, and payment confirmations.</small></p><button onclick="adminSetTab('Billing')">Open Billing</button></div>
    </div>
    ${liveRequestsHtml}`;
  }

  if (state.adminTab === 'Dining Tables') {
    content = `${openSessions.length !== occupiedTableIds.size ? `<div class="duplicate-warning">Duplicate active sessions detected. Active sessions: ${openSessions.length}; occupied physical tables: ${occupiedTableIds.size}; unassigned sessions: ${unassigned.length}.</div>` : ''}
    ${floorSectionHtml}
    ${state.selectedAdminTable ? adminTableDetail(d, state.selectedAdminTable) : ''}
    ${liveRequestsHtml}`;
  }

  if (state.adminTab === 'Orders') {
    content = d.orders.length ? `<div class="data-table-wrap"><table class="data-table">
      <thead><tr><th>Order</th><th>Table</th><th>Customer</th><th>Items</th><th>Total</th><th>Status</th><th>Time</th><th>Action</th></tr></thead>
      <tbody>${d.orders.map(order => {
        const statusLower = String(order.status || '').toLowerCase();
        const canCancel = !['served','cancelled','completed','void'].includes(statusLower);
        return `<tr>
          <td><b>#${esc(String(order.id).slice(0,8))}</b></td>
          <td>\u{1FA91} ${esc(order.table_id)}</td>
          <td>${esc(order.profiles?.name || 'Guest')}${order.profiles?.phone ? `<br><small>${esc(order.profiles.phone)}</small>` : ''}</td>
          <td>${(order.order_items || []).map(line => `${line.quantity} \u00D7 ${esc(line.name)}`).join('<br>') || 'No items'}${order.notes ? `<br><small>${esc(order.notes)}</small>` : ''}</td>
          <td class="money-val"><b>${adminMoney(order.order_items || [])}</b></td>
          <td><span class="status-pill ${esc(statusLower)}">${esc(order.status)}</span></td>
          <td><small>${esc(order.created_at ? new Date(order.created_at).toLocaleString() : '')}</small></td>
          <td>${canCancel ? `<button onclick="adminCancelOrder('${order.id}')">Cancel</button>` : '<small>\u2014</small>'}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>` : '<div class="box"><p>No orders yet.</p></div>';
  }

  if (state.adminTab === 'Menu') {
    const menuCategories = [...new Set(d.menu.map(item => item.category).filter(Boolean))];
    const filteredMenu = d.menu.filter(item => {
      if (state.adminMenuFilter === 'veg' && item.veg !== true && item.veg !== 1) return false;
      if (state.adminMenuFilter === 'nonveg' && (item.veg === true || item.veg === 1)) return false;
      if (state.adminMenuFilter === 'available' && item.available === false) return false;
      if (state.adminMenuFilter === 'unavailable' && item.available !== false) return false;
      if (state.adminMenuCategory !== 'all' && item.category !== state.adminMenuCategory) return false;
      return true;
    });
    const sortedMenu = [...filteredMenu].sort((a, b) => {
      if (state.adminMenuSort === 'price-asc') return Number(a.price || 0) - Number(b.price || 0);
      if (state.adminMenuSort === 'price-desc') return Number(b.price || 0) - Number(a.price || 0);
      return 0;
    });
    const filterButtons = [
      ['all', 'All Items'],
      ['veg', '\u{1F7E2} Veg'],
      ['nonveg', '\u{1F534} Non-Veg'],
      ['available', '\u2705 Available'],
      ['unavailable', 'Unavailable']
    ];
    content = `<div class="box admin-add-dish-card">
      <div class="section-header" style="margin-top:0"><h3>\u2795 Add new dish</h3><small>${d.menu.length} total items</small></div>
      <div class="admin-add-dish-grid">
        <input id="adminMenuName" placeholder="Dish name">
        <input id="adminMenuCategory" placeholder="Category">
        <input id="adminMenuPrice" type="number" placeholder="Price (₹)">
        <select id="adminMenuVeg"><option value="true">Veg</option><option value="false">Non-veg</option></select>
        <button class="p" onclick="adminAddMenuItem()">Add dish</button>
      </div>
    </div>
    <div class="box menu-filter-bar">
      <div class="menu-filter-pills">
        ${filterButtons.map(([key, label]) => `<button class="${state.adminMenuFilter === key ? 'on' : ''}" onclick="adminSetMenuUi({adminMenuFilter:'${key}'})">${label}</button>`).join('')}
      </div>
      <div class="menu-filter-selects">
        <select aria-label="Filter by category" onchange="adminSetMenuUi({adminMenuCategory:this.value})">
          <option value="all" ${state.adminMenuCategory === 'all' ? 'selected' : ''}>All Categories</option>
          ${menuCategories.map(cat => `<option value="${esc(cat)}" ${state.adminMenuCategory === cat ? 'selected' : ''}>${esc(cat)}</option>`).join('')}
        </select>
        <select aria-label="Sort by price" onchange="adminSetMenuUi({adminMenuSort:this.value})">
          <option value="default" ${state.adminMenuSort === 'default' ? 'selected' : ''}>Default Order</option>
          <option value="price-asc" ${state.adminMenuSort === 'price-asc' ? 'selected' : ''}>Price: Low to High</option>
          <option value="price-desc" ${state.adminMenuSort === 'price-desc' ? 'selected' : ''}>Price: High to Low</option>
        </select>
        <small>Showing ${sortedMenu.length} of ${d.menu.length}</small>
      </div>
    </div>
    <div class="admin-menu-grid">${sortedMenu.map(item => `
      <article class="box admin-menu-card ${item.available === false ? 'is-disabled' : ''}">
        <div class="admin-menu-card-top">
          ${foodImageHtml(item, 'admin-menu-thumb')}
          <div class="admin-menu-head">
            <div class="admin-menu-badges">
              <span class="diet-badge ${item.veg ? '' : 'nonveg'}" title="${item.veg ? 'Veg' : 'Non-Veg'}"></span>
              <span class="category-tag">${esc(CATEGORY_EMOJI[item.category] ? CATEGORY_EMOJI[item.category] + ' ' : '')}${esc(item.category || 'Uncategorized')}</span>
              <span class="status-pill ${item.available === false ? 'unavailable' : 'available'}">${item.available === false ? 'Unavailable' : 'Available'}</span>
            </div>
            <input class="admin-menu-name-input" aria-label="Dish name" value="${esc(item.name)}" onchange="adminUpdateMenuItem('${item.id}',{name:this.value})">
          </div>
        </div>
        ${item.description ? `<div class="admin-menu-desc">${esc(item.description)}</div>` : ''}
        <div class="admin-menu-card-footer">
          <label class="admin-price-wrap"><span>\u20B9</span><input type="number" min="0" aria-label="Dish price" value="${esc(item.price)}" onchange="adminUpdateMenuItem('${item.id}',{price:+this.value})"></label>
          <div class="admin-menu-actions">
            <button onclick="adminUpdateMenuItem('${item.id}',{available:${item.available === false ? 'true' : 'false'}})">${item.available === false ? 'Enable' : 'Disable'}</button>
            <button class="danger-ghost" onclick="adminDeleteMenuItem('${item.id}')">Delete</button>
          </div>
        </div>
      </article>`).join('') || '<div class="box"><p>No menu items match the selected filter.</p></div>'}</div>`;
  }

  if (state.adminTab === 'Tables & QR') {
    content = `<div class="box admin-toolbar"><input id="adminTableId" placeholder="Table number">
      <button class="p" onclick="adminAddTable()">Add table</button>
      <button onclick="adminPrintQrs()">Print QR codes</button></div>
      <div class="grid">${d.tables.map(table => {
        const url = `${location.origin}/r/dine-craft/table/${encodeURIComponent(table.id)}`;
        const occupied = activeAdminSessions(d).some(session => String(session.table_id) === String(table.id));
        return `<div class="box qr-card"><b>\u{1FA91} Table ${esc(table.name || table.id)}</b>
          <div class="qr" data-u="${esc(url)}"></div><small style="word-break:break-all">${esc(url)}</small>
          <span class="status-pill ${occupied ? 'occupied' : 'available'}">${occupied ? 'Occupied' : 'Available'}</span>
          <div class="btn-group"><button onclick="adminDownloadTableQr('${esc(table.id)}', this)">Download</button>
          <button onclick="window.open('/r/dine-craft/table/${encodeURIComponent(table.id)}','_blank')">Open menu</button>
          <button onclick="adminDeleteTable('${esc(table.id)}')">Delete</button></div></div>`;
      }).join('')}</div>`;
  }

  if (state.adminTab === 'Waiters') {
    content = `<div class="cards-grid">${d.waiters.map(waiter => {
      const presence = d.presence.find(item => item.waiter_id === waiter.id);
      const assignedSessions = activeAdminSessions(d).filter(session => session.assigned_waiter_id === waiter.id);
      const workloadCount = activeAdminSessions(d).filter(session => session.assigned_waiter_id === waiter.id).length;
      const effectiveStatus = presenceStatusFromHeartbeat(presence, workloadCount);
      const todayStart = new Date();
      todayStart.setHours(0,0,0,0);
      const handledToday = d.orders.filter(order => order.assigned_waiter_id === waiter.id && new Date(order.created_at) >= todayStart);
      const completedToday = handledToday.filter(order =>
        String(order.status).toLowerCase() === 'served');
      const assignedTables = [...new Set(assignedSessions.map(session => session.table_id))];
      const lastSeen = presence?.last_seen ? new Date(presence.last_seen).toLocaleString() : 'No heartbeat recorded';
      return `<div class="waiter-card">
        <div class="waiter-card-heading"><div class="staff-avatar">${esc((waiter.name || 'W').split(/\s+/).map(p => p[0]).join('').slice(0,2).toUpperCase())}</div><div><b>${esc(waiter.name || waiter.phone || 'Waiter')}</b><p><span class="presence-status ${effectiveStatus}">${effectiveStatus}</span></p></div></div>
        <div class="waiter-card-grid"><span><small>Active sessions</small><b>${workloadCount}</b></span><span><small>Assigned tables</small><b>${assignedTables.length}</b></span><span><small>Orders today</small><b>${handledToday.length}</b></span><span><small>Served today</small><b>${completedToday.length}</b></span></div>
        <p><small>Tables: ${assignedTables.length ? assignedTables.map(id => esc(id)).join(', ') : 'None'}</small></p>
        <p><small>Last heartbeat: ${esc(lastSeen)}</small></p>
      </div>`;
    }).join('') || '<div class="box"><p>No waiter profiles.</p></div>'}</div>`;
  }

  if (state.adminTab === 'Customers') {
    content = d.customers.length ? `<div class="data-table-wrap"><table class="data-table">
      <thead><tr><th>Customer</th><th>Phone</th><th>Sessions</th><th>Latest table</th><th>Total spend</th></tr></thead>
      <tbody>${d.customers.map(customer => {
        const custSessions = d.sessions.filter(session => session.customer_id === customer.id);
        const custOrders = d.orders.filter(order => order.customer_id === customer.id && isBillableOrder(order));
        const totalSpend = custOrders.reduce((sum, order) => sum + (order.order_items || []).reduce((s, l) => s + Number(l.price || 0) * Number(l.quantity || 0), 0), 0);
        const latestTable = custSessions[0]?.table_id || custOrders[0]?.table_id || '\u2014';
        return `<tr>
          <td><b>${esc(customer.name || 'Guest')}</b></td>
          <td>${esc(customer.phone || '\u2014')}</td>
          <td>${custSessions.length}</td>
          <td>${latestTable !== '\u2014' ? '\u{1FA91} ' + esc(latestTable) : '\u2014'}</td>
          <td class="money-val"><b>${money(totalSpend)}</b></td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>` : '<div class="box"><p>No customer records.</p></div>';
  }

  if (state.adminTab === 'Billing') {
    const now = new Date();
    const isToday = iso => {
      if (!iso) return false;
      const dt = new Date(iso);
      return Number.isFinite(dt.getTime()) &&
        dt.getFullYear() === now.getFullYear() &&
        dt.getMonth() === now.getMonth() &&
        dt.getDate() === now.getDate();
    };
    const uniquePayments = Array.from(new Map(d.payments.map(p => [p.id, p])).values());
    const uniqueSessions = Array.from(new Map(d.sessions.map(s => [s.id, s])).values());
    const paidPayments = uniquePayments.filter(payment => payment.status === 'paid' && payment.confirmed_at);
    const todayCollection = paidPayments.reduce((sum, payment) =>
      isToday(payment.confirmed_at) ? sum + Number(payment.amount || 0) : sum, 0);
    const monthCollection = paidPayments.reduce((sum, payment) => {
      const date = new Date(payment.confirmed_at);
      return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()
        ? sum + Number(payment.amount || 0) : sum;
    }, 0);
    const collectionSummary = d.paymentError
      ? '<div class="box n">Collection totals unavailable because payment records could not be loaded.</div>'
      : `<section class="admin-metrics" style="grid-template-columns:repeat(auto-fit,minmax(190px,1fr))">
          <div class="metric-card available"><span>Today's Collection</span><b>${money(todayCollection)}</b></div>
          <div class="metric-card occupied"><span>This Month's Collection</span><b>${money(monthCollection)}</b></div>
          <div class="metric-card"><span>Paid Transactions</span><b>${paidPayments.length}</b></div>
          <div class="metric-card pending"><span>Pending Confirmations</span><b>${uniquePayments.filter(p => p.status === 'pending').length}</b></div>
        </section>`;

    const billingFilterBtns = [
      ['all', 'All Records'],
      ['paid', '\u2705 Paid'],
      ['pending', '\u23F3 Pending'],
      ['unpaid', 'Open / Unpaid']
    ];
    const billingFilterBar = `<div class="box menu-filter-bar">
      <div class="menu-filter-pills">
        ${billingFilterBtns.map(([key, label]) => `<button class="${state.adminBillingFilter === key ? 'on' : ''}" onclick="adminSetMenuUi({adminBillingFilter:'${key}'})">${label}</button>`).join('')}
      </div>
      <small>Persisted payment &amp; invoice history</small>
    </div>`;

    const filteredPayments = uniquePayments.filter(p => {
      const st = String(p.status || '').toLowerCase();
      if (state.adminBillingFilter === 'paid') return st === 'paid';
      if (state.adminBillingFilter === 'pending') return st === 'pending';
      if (state.adminBillingFilter === 'unpaid') return st !== 'paid' && st !== 'pending';
      return true;
    });
    const todayPayments = filteredPayments.filter(p => isToday(p.confirmed_at || p.created_at));
    const olderPayments = filteredPayments.filter(p => !isToday(p.confirmed_at || p.created_at));

    const renderPaymentRows = rows => `<div class="data-table-wrap"><table class="data-table">
      <thead><tr><th>Reference</th><th>Table</th><th>Method</th><th>Amount</th><th>Status</th><th>Date / Time</th><th>Action</th></tr></thead>
      <tbody>${rows.map(payment => {
        const st = String(payment.status || '').toLowerCase();
        const ts = payment.confirmed_at || payment.created_at;
        return `<tr>
          <td><b>${esc(payment.payment_reference)}</b><br><small>Session ${esc(String(payment.session_id).slice(0,8))}</small></td>
          <td>\u{1FA91} ${esc(payment.table_id)}</td>
          <td>${esc(String(payment.method || '').toUpperCase())}</td>
          <td class="money-val"><b>${money(payment.amount)}</b></td>
          <td><span class="status-pill ${st === 'paid' ? 'paid' : st === 'pending' ? 'pending' : 'unpaid'}">${esc(payment.status)}</span></td>
          <td><small>${esc(ts ? new Date(ts).toLocaleString() : '')}</small></td>
          <td>${st === 'pending'
            ? `<div class="btn-group" style="margin-top:0"><button class="p" onclick="adminConfirmPayment('${payment.id}')">\u2705 Confirm</button><button onclick="adminCancelPayment('${payment.id}')">Cancel</button></div>`
            : st === 'paid'
              ? `<button onclick="downloadAdminPaymentReceipt('${payment.id}')">\u{1F9FE} Receipt</button>`
              : '<small>\u2014</small>'}</td>
        </tr>`;
      }).join('')}</tbody>
    </table></div>`;

    const paymentsHtml = d.paymentError
      ? '<div class="box n">Payment records are unavailable. Apply the reviewed payment migration and reload.</div>'
      : !filteredPayments.length
        ? '<div class="box"><p>No payment records match this filter.</p></div>'
        : `${todayPayments.length ? `<div class="section-header"><h3>\u{1F4C5} Today's Transactions</h3><span class="history-group-badge today">${todayPayments.length} today</span></div>${renderPaymentRows(todayPayments)}` : ''}
           ${olderPayments.length ? `<div class="section-header"><h3>\u{1F5C2}\u{FE0F} Earlier Payment History</h3><span class="history-group-badge">${olderPayments.length} earlier</span></div>${renderPaymentRows(olderPayments)}` : ''}`;

    const filteredSessions = uniqueSessions.filter(session => {
      const pendingPayment = uniquePayments.find(payment => payment.session_id === session.id && payment.status === 'pending');
      if (state.adminBillingFilter === 'paid') return session.paid === true;
      if (state.adminBillingFilter === 'pending') return Boolean(pendingPayment) && !session.paid;
      if (state.adminBillingFilter === 'unpaid') return !session.paid && !pendingPayment;
      return true;
    });
    const todaySessions = filteredSessions.filter(s => isToday(s.closed_at || s.created_at));
    const olderSessions = filteredSessions.filter(s => !isToday(s.closed_at || s.created_at));

    const renderSessionInvoices = list => `<div class="cards-grid">${list.map(session => {
      const customer = d.orders.find(order => order.session_id === session.id && isBillableOrder(order))?.profiles;
      const pendingPayment = uniquePayments.find(payment => payment.session_id === session.id && payment.status === 'pending');
      const bill = sessionBillSummary(session, d.orders);
      const billingStatus = session.paid ? 'paid' : session.open === false ? 'closed unpaid' : pendingPayment ? 'payment pending' : 'open';
      const statusClass = session.paid ? 'paid' : pendingPayment ? 'pending' : session.open === false ? 'unpaid' : 'occupied';
      const dt = session.closed_at || session.created_at;
      return `<div class="box"><div class="row"><b>INV-${esc(String(session.id).slice(0,8))}</b><span class="status-pill ${statusClass}">${esc(billingStatus)}</span></div>
        <p>\u{1FA91} Table ${esc(session.table_id)} \u00B7 <b>${esc(customer?.name || 'Name unavailable')}</b>${customer?.phone ? `<br><small>${esc(customer.phone)}</small>` : ''}</p>
        <p><b>Subtotal:</b> <span class="money-val">${money(bill.subtotal)}</span> \u00B7 <b>Total:</b> <span class="money-val">${money(bill.total)}</span></p>
        <p><small>${sessionBillableOrders(session.id, d.orders).length} billable orders${dt ? ' \u00B7 ' + esc(new Date(dt).toLocaleString()) : ''}</small></p>
        <div class="btn-group"><button onclick="adminInvoicePdf('${session.id}',false)">Download PDF</button>
        <button onclick="adminInvoicePdf('${session.id}',true)">Print invoice</button></div></div>`;
    }).join('')}</div>`;

    const invoicesHtml = !filteredSessions.length
      ? '<div class="box"><p>No invoices match this filter.</p></div>'
      : `${todaySessions.length ? `<div class="section-header"><h3>\u{1F4C5} Today's Invoices</h3><span class="history-group-badge today">${todaySessions.length} today</span></div>${renderSessionInvoices(todaySessions)}` : ''}
         ${olderSessions.length ? `<div class="section-header"><h3>\u{1F5C2}\u{FE0F} Earlier Invoices</h3><span class="history-group-badge">${olderSessions.length} earlier</span></div>${renderSessionInvoices(olderSessions)}` : ''}`;

    content = `${collectionSummary}${billingFilterBar}<h2>\u{1F4B3} Payment History</h2>${paymentsHtml}<h2>\u{1F9FE} Session Invoices</h2>${invoicesHtml}`;
  }
  if (state.adminTab === 'Settings') {
    const restaurant = d.restaurant || {};
    const settings = restaurant.settings || {};
    content = `<div class="box settings-card"><label class="row">Restaurant name<input id="adminSettingName" value="${esc(restaurant.name || 'Dine Craft')}"></label>
      <label class="row">Brand colour<input id="adminSettingColor" value="${esc(settings.color || '#6b1f2a')}"></label>
      <label class="row">Logo image URL<input id="adminSettingLogo" value="${esc(settings.logo || '')}"></label>
      <label class="row">Address<input id="adminSettingAddress" value="${esc(settings.address || '')}"></label>
      <label class="row">Contact number<input id="adminSettingPhone" value="${esc(settings.phone || '')}"></label>
      <label class="row">Tax %<input id="adminSettingTax" type="number" value="${esc(settings.tax ?? 5)}"></label>
      <label class="row">UPI ID<input id="adminSettingUpi" value="${esc(settings.upi || '')}"></label>
      <label class="row">UPI payee / restaurant name<input id="adminSettingUpiPayee" value="${esc(settings.upi_payee_name || '')}"></label>
      <label class="row">Reference QR image URL (optional)<input id="adminSettingUpiQr" value="${esc(settings.upi_static_qr_url || '')}"></label>
      <label class="row">Enable UPI payments<input id="adminSettingUpiEnabled" type="checkbox" ${settings.upi_enabled === true ? 'checked' : ''}></label>
      <p><small>The dynamic bill QR uses the configured UPI ID and payee. The optional image is reference-only.</small></p>
      <label class="row">Deployed site URL<input id="adminSettingUrl" value="${esc(settings.url || '')}"></label>
      <button class="p" onclick="adminSaveSettings()">Save settings</button></div>`;
  }

  const adminTabIcon = {
    Overview: '\u{1F4CA}',
    'Dining Tables': '\u{1FA91}',
    Orders: '\u{1F37D}\u{FE0F}',
    Menu: '\u{1F4CB}',
    'Tables & QR': '\u{1F4F1}',
    Waiters: '\u{1F468}\u{200D}\u{1F373}',
    Customers: '\u{1F465}',
    Billing: '\u{1F4B3}',
    Settings: '\u2699\u{FE0F}'
  };
  const adminBadges = {
    Orders: activeOrders.length,
    Billing: pendingPayments.length
  };
  render(`<div class="saas-shell">
    <aside class="saas-sidebar">
      <div class="saas-brand">
        <div class="saas-brand-icon">\u{1F37D}\u{FE0F}</div>
        <div class="saas-brand-text"><b>Dine Craft</b><small>Admin Console</small></div>
      </div>
      <nav class="saas-nav" aria-label="Admin navigation">
        ${tabs.map(tab => `<button class="saas-nav-btn ${tab === state.adminTab ? 'active' : ''}" onclick="adminSetTab('${tab}')"><span>${adminTabIcon[tab] || ''} ${tab}</span>${adminBadges[tab] ? `<span class="nav-badge">${adminBadges[tab]}</span>` : ''}</button>`).join('')}
      </nav>
      <div class="saas-sidebar-footer">
        <button onclick="staffLogout()">Log out</button>
      </div>
    </aside>
    <div class="saas-workspace">
      <div class="saas-topbar">
        <div class="saas-topbar-title"><h1>${adminTabIcon[state.adminTab] || ''} ${esc(state.adminTab)}</h1><small>${esc(d.restaurant?.name || 'Dine Craft')}</small></div>
        <div class="saas-topbar-meta">
          <span class="status-pill ok">${occupiedTableIds.size}/${d.tables.length} tables active</span>
          <span class="status-pill ${pendingPayments.length ? 'pending' : 'ok'}">${pendingPayments.length} pending payments</span>
        </div>
      </div>
      <main class="saas-content">${d.errors.length ? '<div class="box n">Some optional data could not be loaded. Check Supabase RLS/schema.</div>' : ''}${content}</main>
    </div>
  </div>`);
  document.querySelectorAll('.qr').forEach(element => window.QRCode && new QRCode(element, { text: element.dataset.u, width: 140, height: 140 }));
}

async function adminSetTab(tab) { state.adminTab = tab; await renderAdmin(); }
async function adminSetMenuUi(patch) { Object.assign(state, patch); await renderAdmin(); }

async function adminSelectTable(tableId) {
  state.selectedAdminTable = tableId;
  await renderAdmin();
  document.querySelector('.table-detail-panel')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function adminCloseTableDetail() {
  state.selectedAdminTable = null;
  await renderAdmin();
}

async function adminAssignSession(id, waiterId) {
  try {
    const { error } = await client.rpc('admin_assign_session_waiter', {
      p_session_id: id,
      p_waiter_id: waiterId || null
    });
    if (error) throw error;
    await renderAdmin();
  } catch (error) {
    alert(`Waiter assignment failed: ${error.message}`);
  }
}

async function adminConfirmPayment(paymentId) {
  try {
    const payment = state.adminData?.payments.find(item => item.id === paymentId);
    if (!payment || payment.status !== 'pending') throw new Error('Pending payment not found.');
    const verificationMessage = payment.method === 'cash'
      ? 'Confirm only after physically receiving the cash from the customer.'
      : 'Confirm only after independently verifying the payment in the restaurant bank/UPI app.';
    if (!confirm(`${verificationMessage}\n\nConfirm ${payment.method.toUpperCase()} payment of ${money(payment.amount)} for table ${payment.table_id}?`)) return;
    const { error } = await client.rpc('confirm_session_payment', { p_payment_id: paymentId });
    if (error) throw error;
  } catch (error) {
    alert(`Unable to confirm payment: ${error.message}`);
  }
  await renderAdmin();
}

async function adminCancelPayment(paymentId) {
  try {
    if (!confirm('Cancel this pending request only if the restaurant has not received payment.')) return;
    const { error } = await client.rpc('cancel_session_payment', { p_payment_id: paymentId });
    if (error) throw error;
  } catch (error) {
    alert(`Unable to cancel payment request: ${error.message}`);
  }
  await renderAdmin();
}

async function adminCancelOrder(id) {
  if (!confirm('Cancel this order?')) return;
  const { error } = await client.from('orders').update({ status: 'cancelled' }).eq('id', id);
  if (error) return alert(error.message);
  await renderAdmin();
}

async function adminAddMenuItem() {
  const restaurantId = state.adminData?.restaurant?.id;
  const name = $('adminMenuName')?.value.trim();
  const category = $('adminMenuCategory')?.value.trim();
  const price = Number($('adminMenuPrice')?.value);
  const veg = $('adminMenuVeg')?.value === 'true';
  if (!restaurantId || !name || !category || !(price >= 0)) return alert('Enter a name, category and valid price.');
  const { error } = await client.from('menu_items').insert({ restaurant_id: restaurantId, name, category, price, veg, available: true });
  if (error) return alert(error.message);
  await renderAdmin();
}

async function adminUpdateMenuItem(id, patch) {
  const { error } = await client.from('menu_items').update(patch).eq('id', id);
  if (error) return alert(error.message);
  await renderAdmin();
}

async function adminDeleteMenuItem(id) {
  if (!confirm('Delete this dish?')) return;
  const { error } = await client.from('menu_items').delete().eq('id', id);
  if (error) return alert(error.message);
  await renderAdmin();
}

async function adminAddTable() {
  const restaurantId = state.adminData?.restaurant?.id;
  const id = $('adminTableId')?.value.trim();
  if (!restaurantId || !id) return alert('Enter a table number.');
  const { error } = await client.from('tables').insert({ restaurant_id: restaurantId, id, name: id });
  if (error) return alert(error.message);
  await renderAdmin();
}

async function adminDeleteTable(id) {
  if (!confirm('Delete this table?')) return;
  const { error } = await client.from('tables').delete().eq('id', id);
  if (error) return alert(error.message);
  await renderAdmin();
}

function adminDownloadTableQr(id, button) {
  const source = button.closest('.box')?.querySelector('canvas') || button.closest('.box')?.querySelector('img');
  if (!source) return alert('QR is not ready yet.');
  const link = document.createElement('a');
  link.href = source.tagName === 'CANVAS' ? source.toDataURL() : source.src;
  link.download = `table-${id}.png`;
  link.click();
}

function adminPrintQrs() {
  const boxes = [...document.querySelectorAll('#a main .grid .box')];
  if (!boxes.length) return;
  const printWindow = window.open('', '_blank');
  if (!printWindow) return alert('Popup blocked.');
  printWindow.document.write(`<html><head><title>Table QR codes</title></head><body>${boxes.map(box => box.innerHTML).join('')}</body></html>`);
  printWindow.document.close();
  printWindow.focus();
  printWindow.print();
}

function adminInvoicePdf(sessionId, print) {
  const session = state.adminData?.sessions.find(item => item.id === sessionId);
  if (!session || !window.jspdf) return alert('Invoice or PDF library unavailable.');

  const related = sessionBillableOrders(sessionId, state.adminData?.orders || []);
  const lines = related.flatMap(order => order.order_items || []);
  const customer = related.find(order => order.profiles)?.profiles || {};
  const doc = new jspdf.jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const invoiceNo = `INV-${String(session.id).slice(0, 8)}`;
  const currency = value => `INR ${Number(value || 0).toFixed(2)}`;
  const brand = [107, 31, 42];
  const gold = [201, 164, 92];
  const ink = [45, 42, 43];
  const muted = [115, 108, 108];
  const bill = sessionBillSummary(session, related);
  const { subtotal, discount, tax, total } = bill;
  const dateText = new Date(session.opened_at || session.created_at || Date.now()).toLocaleDateString('en-IN');

  const drawHeader = () => {
    doc.setFillColor(...brand);
    doc.rect(0, 0, pageWidth, 42, 'F');
    doc.setFillColor(...gold);
    doc.rect(0, 42, pageWidth, 2, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(21);
    doc.text(state.adminData?.restaurant?.name || 'Dine Craft', 15, 19);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(245, 226, 210);
    doc.text('DINING EXPERIENCE  |  RESTAURANT INVOICE', 15, 29);
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(invoiceNo, pageWidth - 15, 19, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.text(`TABLE ${session.table_id}`, pageWidth - 15, 29, { align: 'right' });
  };

  drawHeader();
  let y = 55;

  doc.setFillColor(250, 246, 242);
  doc.roundedRect(15, y, pageWidth - 30, 32, 3, 3, 'F');
  doc.setTextColor(...brand);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text('BILL TO', 21, y + 9);
  doc.text('ORDER DETAILS', 112, y + 9);

  doc.setTextColor(...ink);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Customer: ${customer.name || 'Name unavailable'}`, 21, y + 18);
  doc.text(`Phone: ${customer.phone || 'Not provided'}`, 21, y + 25);
  doc.text(`Table: ${session.table_id}`, 112, y + 18);
  doc.text(`Date: ${dateText}`, 112, y + 25);

  y += 45;
  const drawTableHeader = () => {
    doc.setFillColor(...brand);
    doc.roundedRect(15, y - 6, pageWidth - 30, 11, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('ITEM DESCRIPTION', 20, y + 1);
    doc.text('QTY', 130, y + 1, { align: 'right' });
    doc.text('PRICE', 160, y + 1, { align: 'right' });
    doc.text('AMOUNT', pageWidth - 20, y + 1, { align: 'right' });
    y += 12;
  };

  drawTableHeader();
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);

  lines.forEach((line, index) => {
    if (y > pageHeight - 58) {
      doc.addPage();
      drawHeader();
      y = 57;
      drawTableHeader();
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(9);
    }

    const quantity = Number(line.quantity || 0);
    const price = Number(line.price || 0);

    if (index % 2 === 0) {
      doc.setFillColor(250, 247, 244);
      doc.rect(15, y - 5, pageWidth - 30, 10, 'F');
    }

    doc.setTextColor(...ink);
    doc.text(String(line.name || 'Item').slice(0, 48), 20, y);
    doc.text(String(quantity), 130, y, { align: 'right' });
    doc.text(currency(price), 160, y, { align: 'right' });
    doc.text(currency(price * quantity), pageWidth - 20, y, { align: 'right' });
    y += 10;
  });

  y += 9;
  if (y > pageHeight - 62) {
    doc.addPage();
    drawHeader();
    y = 58;
  }

  const right = pageWidth - 20;
  const summaryX = 112;
  const summaryWidth = pageWidth - summaryX - 15;

  doc.setDrawColor(230, 220, 214);
  doc.line(summaryX, y - 5, pageWidth - 15, y - 5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...muted);
  doc.text('Subtotal', summaryX + 5, y + 3);
  doc.setTextColor(...ink);
  doc.text(currency(subtotal), right, y + 3, { align: 'right' });
  y += 8;

  if (discount > 0) {
    doc.setTextColor(...muted);
    doc.text('Discount', summaryX + 5, y + 3);
    doc.setTextColor(40, 125, 85);
    doc.text(`-${currency(discount)}`, right, y + 3, { align: 'right' });
    y += 8;
  }

  if (tax > 0) {
    doc.setTextColor(...muted);
    doc.text('Tax', summaryX + 5, y + 3);
    doc.setTextColor(...ink);
    doc.text(currency(tax), right, y + 3, { align: 'right' });
    y += 8;
  }

  y += 3;
  doc.setFillColor(...brand);
  doc.roundedRect(summaryX, y, summaryWidth, 19, 2, 2, 'F');
  doc.setFillColor(...gold);
  doc.rect(summaryX, y, 2, 19, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('GRAND TOTAL', summaryX + 7, y + 12);
  doc.setFontSize(11);
  doc.text(currency(total), right - 3, y + 12, { align: 'right' });

  y += 28;
  if (y > pageHeight - 30) {
    doc.addPage();
    drawHeader();
    y = 60;
  }

  doc.setTextColor(...brand);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(`PAYMENT STATUS: ${String(session.payment_status || (session.paid ? 'paid' : 'unpaid')).toUpperCase()}`, 15, y);

  doc.setDrawColor(...gold);
  doc.line(15, pageHeight - 23, pageWidth - 15, pageHeight - 23);
  doc.setTextColor(...muted);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.text('Thank you for dining with us!', pageWidth / 2, pageHeight - 16, { align: 'center' });

  if (print) {
    doc.autoPrint();
    window.open(doc.output('bloburl'));
  } else {
    doc.save(`${invoiceNo}.pdf`);
  }
}
function generatePaymentReceipt(session, payment, orders, customer, restaurantNameValue) {
  if (!session || !payment || payment.status !== 'paid' || !window.jspdf) {
    throw new Error('A confirmed payment and PDF library are required to create a receipt.');
  }

  const doc = new jspdf.jsPDF();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 15;
  const contentWidth = pageWidth - margin * 2;
  const bill = sessionBillSummary(session, orders);
  const lines = sessionBillableOrders(session.id, orders)
    .flatMap(order => order.order_items || []);

  const navy = [28, 34, 46];
  const gold = [198, 155, 75];
  const charcoal = [42, 46, 54];
  const muted = [108, 114, 124];
  const offWhite = [252, 250, 246];
  const cardBg = [247, 243, 236];
  const ruleColor = [226, 219, 206];
  const paidBg = [234, 246, 239];
  const paidInk = [23, 114, 69];

  const fmtInr = value => `INR ${Number(value || 0).toFixed(2)}`;
  const paidTimestamp = payment.confirmed_at || payment.created_at || session.closed_at || session.created_at;
  const dateText = paidTimestamp ? new Date(paidTimestamp).toLocaleString('en-IN') : '';
  const methodLabel = String(payment.method || '').toUpperCase();
  const brandTitle = restaurantNameValue || 'Dine Craft';
  const refText = String(payment.payment_reference || `SESS-${String(session.id).slice(0, 8)}`);

  const drawPageBackgroundAndHeader = () => {
    doc.setFillColor(...offWhite);
    doc.rect(0, 0, pageWidth, pageHeight, 'F');

    doc.setFillColor(...navy);
    doc.rect(0, 0, pageWidth, 38, 'F');
    doc.setFillColor(...gold);
    doc.rect(0, 38, pageWidth, 1.8, 'F');

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(20);
    doc.text(brandTitle, margin, 17);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(224, 215, 198);
    doc.text('PAYMENT RECEIPT', margin, 26);

    doc.setFillColor(...paidBg);
    doc.roundedRect(pageWidth - margin - 24, 9, 24, 8, 2, 2, 'F');
    doc.setTextColor(...paidInk);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text('PAID', pageWidth - margin - 12, 14.5, { align: 'center' });

    doc.setTextColor(236, 239, 244);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.text(`Ref: ${refText}`, pageWidth - margin, 26, { align: 'right' });
  };

  const drawTableHeader = startY => {
    doc.setFillColor(...navy);
    doc.roundedRect(margin, startY, contentWidth, 9.5, 1.5, 1.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('ITEM', margin + 4, startY + 6.2);
    doc.text('QTY', pageWidth - 78, startY + 6.2, { align: 'right' });
    doc.text('UNIT PRICE', pageWidth - 45, startY + 6.2, { align: 'right' });
    doc.text('AMOUNT', pageWidth - margin - 4, startY + 6.2, { align: 'right' });
    return startY + 13.5;
  };

  drawPageBackgroundAndHeader();
  let y = 47;

  // Metadata card (only actual available fields)
  const hasPhone = Boolean(customer?.phone);
  const hasUpiVpa = payment.method === 'upi' && Boolean(payment.upi_vpa);
  const metaHeight = hasPhone || hasUpiVpa ? 33 : 27;
  doc.setFillColor(...cardBg);
  doc.setDrawColor(...ruleColor);
  doc.roundedRect(margin, y, contentWidth, metaHeight, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  doc.setTextColor(...gold);
  doc.text('RECEIPT DETAILS', margin + 5, y + 6.5);
  doc.text('GUEST & TABLE', margin + contentWidth / 2 + 4, y + 6.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...charcoal);
  doc.text(`Reference: ${refText}`, margin + 5, y + 13);
  doc.text(`Date: ${dateText || 'Confirmed'}`, margin + 5, y + 19);
  doc.text(`Method: ${methodLabel}${hasUpiVpa ? ` (${payment.upi_vpa})` : ''}`, margin + 5, y + 25);

  doc.text(`Table: ${session.table_id}`, margin + contentWidth / 2 + 4, y + 13);
  doc.text(`Customer: ${customer?.name || 'Guest'}`, margin + contentWidth / 2 + 4, y + 19);
  if (hasPhone) {
    doc.text(`Phone: ${customer.phone}`, margin + contentWidth / 2 + 4, y + 25);
  }

  y += metaHeight + 8;
  y = drawTableHeader(y);

  // Itemised lines with wrapping & clean pagination
  lines.forEach((line, index) => {
    const quantity = Number(line.quantity || 0);
    const price = Number(line.price || 0);
    const wrappedName = doc.splitTextToSize(String(line.name || 'Item'), 88);
    const rowHeight = Math.max(8, wrappedName.length * 4.6 + 3.5);

    if (y + rowHeight > pageHeight - 58) {
      doc.addPage();
      drawPageBackgroundAndHeader();
      y = drawTableHeader(47);
    }

    if (index % 2 === 0) {
      doc.setFillColor(...cardBg);
      doc.rect(margin, y - 4.5, contentWidth, rowHeight, 'F');
    }

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...charcoal);
    doc.text(wrappedName, margin + 4, y);
    doc.text(String(quantity), pageWidth - 78, y, { align: 'right' });
    doc.text(fmtInr(price), pageWidth - 45, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(fmtInr(price * quantity), pageWidth - margin - 4, y, { align: 'right' });

    y += rowHeight;
  });

  if (!lines.length) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(...muted);
    doc.text('No billable items recorded.', margin + 4, y);
    y += 9;
  }

  // Totals & Paid Status block
  if (y > pageHeight - 66) {
    doc.addPage();
    drawPageBackgroundAndHeader();
    y = 49;
  }

  y += 5;
  const summaryX = pageWidth - margin - 82;
  const summaryWidth = 82;
  const rightEdge = pageWidth - margin - 4;

  doc.setDrawColor(...ruleColor);
  doc.line(summaryX, y - 2, pageWidth - margin, y - 2);
  y += 4;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...muted);
  doc.text('Subtotal', summaryX + 3, y);
  doc.setTextColor(...charcoal);
  doc.text(fmtInr(bill.subtotal), rightEdge, y, { align: 'right' });
  y += 6.5;

  doc.setTextColor(...muted);
  doc.text('Discount', summaryX + 3, y);
  doc.setTextColor(...(bill.discount > 0 ? paidInk : charcoal));
  doc.text(bill.discount > 0 ? `-${fmtInr(bill.discount)}` : fmtInr(0), rightEdge, y, { align: 'right' });
  y += 6.5;

  doc.setTextColor(...muted);
  doc.text('Tax', summaryX + 3, y);
  doc.setTextColor(...charcoal);
  doc.text(fmtInr(bill.tax), rightEdge, y, { align: 'right' });
  y += 5;

  doc.setFillColor(...navy);
  doc.roundedRect(summaryX, y, summaryWidth, 14, 2, 2, 'F');
  doc.setFillColor(...gold);
  doc.rect(summaryX, y, 2.2, 14, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.text('TOTAL PAID', summaryX + 6, y + 9);
  doc.setFontSize(10.5);
  doc.text(fmtInr(payment.amount), rightEdge, y + 9, { align: 'right' });

  doc.setFillColor(...paidBg);
  doc.roundedRect(margin, y, 66, 14, 2, 2, 'F');
  doc.setTextColor(...paidInk);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(`STATUS: PAID (${methodLabel})`, margin + 4, y + 6.2);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.text(`Ref: ${refText}`, margin + 4, y + 11);

  // Elegant footer on every page
  const pageCount = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pageCount; p += 1) {
    doc.setPage(p);
    doc.setDrawColor(...gold);
    doc.line(margin, pageHeight - 20, pageWidth - margin, pageHeight - 20);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...charcoal);
    doc.text(`Thank you for dining with ${brandTitle}!`, pageWidth / 2, pageHeight - 13.5, { align: 'center' });
    doc.setFontSize(7.5);
    doc.setTextColor(...muted);
    doc.text(
      pageCount > 1 ? `${refText}  |  Page ${p} of ${pageCount}` : `${refText}  |  Confirmed Payment Receipt`,
      pageWidth / 2,
      pageHeight - 8.5,
      { align: 'center' }
    );
  }

  doc.save(`receipt-${payment.payment_reference}.pdf`);
}

function downloadCustomerReceipt(paymentId) {
  try {
    const currentPayment = state.payments.find(payment => payment.id === paymentId);
    const previousBill = state.previousBills.find(record => record.payment?.id === paymentId);
    const payment = currentPayment || previousBill?.payment;
    const session = previousBill?.session || state.customerSession;
    const orders = previousBill?.orders || state.orders;
    if (!payment || payment.status !== 'paid') throw new Error('The payment has not been confirmed.');
    generatePaymentReceipt(session, payment, orders, state.profile, restaurantName());
  } catch (error) {
    alert(`Unable to download receipt: ${error.message}`);
  }
}

function downloadAdminPaymentReceipt(paymentId) {
  try {
    const payment = state.adminData?.payments?.find(item => item.id === paymentId);
    const session = state.adminData?.sessions?.find(item => item.id === payment?.session_id);
    const orders = (state.adminData?.orders || []).filter(order => order.session_id === payment?.session_id);
    const customer = orders.find(order => order.profiles)?.profiles;
    if (!payment) throw new Error('Payment not found.');
    generatePaymentReceipt(session, payment, orders, customer, state.adminData?.restaurant?.name);
  } catch (error) {
    alert(`Unable to download receipt: ${error.message}`);
  }
}

async function adminSaveSettings() {
  const restaurant = state.adminData?.restaurant;
  if (!restaurant) return alert('Restaurant not found.');
  const upi = $('adminSettingUpi')?.value.trim() || '';
  const upiPayee = $('adminSettingUpiPayee')?.value.trim() || '';
  const upiQrUrl = $('adminSettingUpiQr')?.value.trim() || '';
  const upiEnabled = $('adminSettingUpiEnabled')?.checked === true;
  if (upiEnabled && (!isValidUpiVpa(upi) || !upiPayee)) {
    return alert('Enable UPI only after entering a valid UPI ID and payee name.');
  }
  if (upiQrUrl) {
    let parsedQrUrl;
    try { parsedQrUrl = new URL(upiQrUrl); }
    catch { return alert('Enter a valid HTTPS reference QR image URL.'); }
    if (parsedQrUrl.protocol !== 'https:') return alert('The reference QR image URL must use HTTPS.');
  }
  const settings = {
    ...(restaurant.settings || {}),
    color: $('adminSettingColor')?.value,
    logo: $('adminSettingLogo')?.value,
    address: $('adminSettingAddress')?.value,
    phone: $('adminSettingPhone')?.value,
    tax: Number($('adminSettingTax')?.value || 0),
    upi,
    upi_payee_name: upiPayee,
    upi_static_qr_url: upiQrUrl || null,
    upi_enabled: upiEnabled,
    url: $('adminSettingUrl')?.value
  };
  const patch = { name: $('adminSettingName')?.value.trim(), settings };
  const { error } = await client.from('restaurants').update(patch).eq('id', restaurant.id);
  if (error) return alert(error.message);
  await renderAdmin();
}

async function staffLogout() {
  stopWaiterHeartbeat();
  waiterRepeatingNotifications.forEach(entry => clearInterval(entry.timer));
  waiterRepeatingNotifications.clear();
  if (waiterNotificationRecoveryTimer) clearInterval(waiterNotificationRecoveryTimer);
  waiterNotificationRecoveryTimer = null;
  waiterNotificationRecoveryInFlight = false;
  waiterNotificationIds.clear();
  waiterRealtimeEverSubscribed = false;
  waiterRealtimeRecoveryPending = false;
  adminRealtimeEverSubscribed = false;

  if (waiterPresenceActive) {
    try {
      await updateWaiterPresence('offline');
    } catch (error) {
      console.warn('[Waiter Presence Logout]', error.message);
    }
    waiterPresenceActive = false;
  }

  if (state.staffRealtime.length) {
    await Promise.all(state.staffRealtime.map(channel => client.removeChannel(channel)));
    state.staffRealtime = [];
    state.staffRealtimeRole = null;
  }
  await client.auth.signOut();
  location.reload();
}

async function subscribeStaff(role) {
  if (state.staffRealtime.length && state.staffRealtimeRole === role) return;
  if (state.staffRealtime.length) {
    await Promise.all(state.staffRealtime.map(channel => client.removeChannel(channel)));
    state.staffRealtime = [];
  }
  state.staffRealtimeRole = role;
  const tables = ['orders', 'order_items', 'sessions', 'service_requests', 'waiter_presence', 'menu_items', 'tables', 'profiles', 'restaurants'];
  const { error: paymentsTableError } = await client.from('payments').select('id').limit(0);
  if (paymentsTableError) {
    console.warn('[Staff Realtime payments]', paymentsTableError.message);
  } else {
    tables.push('payments');
  }
  const statuses = new Map(tables.map(table => [table, 'CONNECTING']));
  state.staffRealtime = tables.map(table => client.channel(`dine-craft-${role}-${table}-${Date.now()}`)
    .on('postgres_changes', { event: '*', schema: 'public', table }, payload =>
      handleStaffRealtime(role, table, payload).catch(error => console.error(`[Staff Realtime ${table}]`, error.message))));

  state.staffRealtime.forEach((channel, index) => {
    const table = tables[index];
    channel.subscribe(status => {
      const wasFullySubscribed = tables.every(name => statuses.get(name) === 'SUBSCRIBED');
      statuses.set(table, status);
      const isFullySubscribed = tables.every(name => statuses.get(name) === 'SUBSCRIBED');
      if (role === 'waiter') {
        if (isFullySubscribed) {
          if (waiterRealtimeEverSubscribed && !wasFullySubscribed) waiterRealtimeRecoveryPending = true;
          waiterRealtimeEverSubscribed = true;
        }
        const failedStatus = tables.map(name => statuses.get(name))
          .find(value => value !== 'SUBSCRIBED' && value !== 'CONNECTING');
        state.waiterRealtimeStatus = isFullySubscribed ? 'SUBSCRIBED' : failedStatus || 'CONNECTING';
        const statusElement = $('waiterRealtimeStatus');
        if (statusElement) statusElement.textContent = state.waiterRealtimeStatus;
      }
      if (role === 'admin' && isFullySubscribed) {
        if (!adminRealtimeEverSubscribed) {
          adminRealtimeEverSubscribed = true;
        } else if (!wasFullySubscribed) {
          scheduleStaffRefresh('admin');
        }
      }
      if (status !== 'SUBSCRIBED') console.warn(`[${role} Realtime ${table}]`, status);
    });
  });
}

function scheduleStaffRefresh(role) {
  queuedStaffRefreshRole = role;
  if (staffRefreshTimer) clearTimeout(staffRefreshTimer);
  staffRefreshTimer = setTimeout(async () => {
    staffRefreshTimer = null;
    if (staffRefreshInFlight) {
      staffRefreshPending = true;
      return;
    }
    const refreshRole = queuedStaffRefreshRole;
    queuedStaffRefreshRole = null;
    staffRefreshInFlight = true;
    try {
      if (refreshRole === 'admin') await renderAdmin();
      else if (refreshRole === 'waiter') await renderWaiter();
    } catch (error) {
      console.error(`[${refreshRole} Realtime refresh]`, error.message);
      const main = document.querySelector('#a main');
      if (main) main.insertAdjacentHTML('afterbegin', `<div class="box n">Dashboard refresh failed: ${esc(error.message)}</div>`);
    } finally {
      staffRefreshInFlight = false;
      if (staffRefreshPending || queuedStaffRefreshRole) {
        staffRefreshPending = false;
        scheduleStaffRefresh(queuedStaffRefreshRole || refreshRole);
      }
    }
  }, 150);
}

async function handleStaffRealtime(role, table, payload) {
  if (role === 'admin') {
    scheduleStaffRefresh(role);
    return;
  }
  if (role !== 'waiter') return;

  const event = payload.eventType;
  const row = payload.new || payload.old || {};
  const id = row.id || row.waiter_id || `${table}-${event}`;
  const dedupeKey = `${table}:${event}:${id}`;
  const { data: { user } } = await client.auth.getUser();
  if (!user) return;
  const { data: presence, error: presenceError } = await client.from('waiter_presence')
    .select('status,last_seen')
    .eq('waiter_id', user.id)
    .maybeSingle();
  if (presenceError) console.warn('[Waiter Realtime presence]', presenceError.message);
  const lastSeen = Date.parse(presence?.last_seen || '');
  const presenceAge = Date.now() - lastSeen;
  const online = ['available', 'busy'].includes(presenceStatusFromHeartbeat(presence, 0));

  if (waiterNotificationIds.has(dedupeKey)) {
    return;
  }

  if (table === 'sessions' && event === 'UPDATE') {
    if (row.assigned_waiter_id || row.open === false || row.status === 'closed') {
      stopWaiterSessionNotifications(row.id);
      if (row.assigned_waiter_id && row.assigned_waiter_id !== user.id) {
        waiterNotificationIds.add(dedupeKey);
        const { data: assignedProfile, error } = await client.from('profiles')
          .select('name')
          .eq('id', row.assigned_waiter_id)
          .maybeSingle();
        if (error) console.warn('[Waiter assignment name]', error.message);
        addWaiterNotification(
          `Table ${row.table_id || ''} accepted`,
          assignedProfile?.name ? `Accepted by ${assignedProfile.name}.` : 'Already accepted by another waiter.',
          false
        );
      }
    }
  } else if (table === 'sessions' && event === 'INSERT' && row.open && !row.assigned_waiter_id && online) {
    notifyWaiterWork(`New unassigned table ${row.table_id || ''}`, 'A new table is available to accept.', row.id, dedupeKey, 'session');
  } else if (table === 'orders' && event === 'INSERT' && online &&
      (!row.assigned_waiter_id || row.assigned_waiter_id === user.id)) {
    notifyWaiterWork(`New order at table ${row.table_id || ''}`, `Order ${String(row.id || '').slice(0,8)}`, row.session_id, dedupeKey, 'order');
  } else if (table === 'orders' && event === 'UPDATE' && !['new', 'new_order'].includes(String(row.status || '').toLowerCase())) {
    stopWaiterNotification(`orders:INSERT:${row.id}`);
  } else if (table === 'service_requests' && event === 'UPDATE') {
    const requestKey = `service_requests:INSERT:${row.id}`;
    if (row.assigned_waiter_id || ['accepted', 'completed'].includes(String(row.status || '').toLowerCase())) {
      stopWaiterNotification(requestKey);
      if (row.assigned_waiter_id && row.assigned_waiter_id !== user.id) {
        waiterNotificationIds.add(dedupeKey);
        const { data: assignedProfile, error } = await client.from('profiles')
          .select('name')
          .eq('id', row.assigned_waiter_id)
          .maybeSingle();
        if (error) console.warn('[Waiter request assignment name]', error.message);
        addWaiterNotification(
          `Request at table ${row.table_id || ''} accepted`,
          assignedProfile?.name ? `Accepted by ${assignedProfile.name}.` : 'Already accepted by another waiter.',
          false
        );
      }
    }
  } else if (table === 'service_requests' && event === 'INSERT' && online &&
      (!row.assigned_waiter_id || row.assigned_waiter_id === user.id)) {
    notifyWaiterWork(`Service request at table ${row.table_id || ''}`, String(row.request_type || 'Request'), row.session_id, dedupeKey, 'service_request');
  } else if (table === 'payments' && event === 'INSERT' && online &&
      row.status === 'pending' && row.assigned_waiter_id === user.id) {
    notifyWaiterWork(
      `Payment pending at table ${row.table_id || ''}`,
      `${String(row.method || '').toUpperCase()} \u00B7 ${money(row.amount)}`,
      row.session_id,
      dedupeKey,
      'payment'
    );
  } else if (table === 'payments' && event === 'UPDATE') {
    const paymentKey = `payments:INSERT:${row.id}`;
    if (row.status !== 'pending' || row.assigned_waiter_id !== user.id) {
      stopWaiterNotification(paymentKey);
    } else if (online) {
      notifyWaiterWork(
        `Payment pending at table ${row.table_id || ''}`,
        `${String(row.method || '').toUpperCase()} \u00B7 ${money(row.amount)}`,
        row.session_id,
        paymentKey,
        'payment'
      );
    }
  }
  scheduleStaffRefresh(role);
}

function notifyWaiterWork(title, message, sessionId, dedupeKey, kind) {
  if (waiterNotificationIds.has(dedupeKey)) return;
  waiterNotificationIds.add(dedupeKey);

  if (['session', 'order'].includes(kind) && sessionId) {
    const alreadyRinging = Array.from(waiterRepeatingNotifications.values())
      .some(entry => entry.sessionId === sessionId && ['session', 'order'].includes(entry.kind));
    if (alreadyRinging) {
      const existing = state.waiterNotifications.find(notification =>
        notification.sessionId === sessionId && ['session', 'order'].includes(notification.kind));
      if (existing) {
        existing.title = title;
        existing.message = message;
        existing.at = new Date().toISOString();
      } else {
        addWaiterNotification(title, message, false, sessionId, null, kind);
      }
      return;
    }
  }

  addWaiterNotification(title, message, true, sessionId, dedupeKey, kind);
}

function addWaiterNotification(title, message, shouldSound, sessionId, dedupeKey, kind) {
  state.waiterNotifications.unshift({ title, message, at: new Date().toISOString(), sessionId, dedupeKey, kind });
  state.waiterNotifications = state.waiterNotifications.slice(0, 6);
  if (shouldSound) {
    playWaiterNotificationSound();
    if (dedupeKey && !waiterRepeatingNotifications.has(dedupeKey)) {
      const timer = setInterval(() => {
        const previousStatus = state.waiterAudioStatus;
        const played = playWaiterNotificationSound();
        if (!played && previousStatus !== state.waiterAudioStatus) scheduleStaffRefresh('waiter');
      }, 12000);
      waiterRepeatingNotifications.set(dedupeKey, { timer, sessionId, kind });
      startWaiterNotificationRecovery();
    }
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    try { new Notification(title, { body: message }); }
    catch (error) { console.warn('[Waiter Notification]', error.message); }
  }
}

function stopWaiterSessionNotifications(sessionId) {
  if (!sessionId) return;
  waiterRepeatingNotifications.forEach((entry, key) => {
    if (entry.sessionId === sessionId && entry.kind !== 'service_request') {
      clearInterval(entry.timer);
      waiterRepeatingNotifications.delete(key);
    }
  });
  state.waiterNotifications = state.waiterNotifications.filter(notification =>
    notification.sessionId !== sessionId || !notification.dedupeKey || notification.kind === 'service_request');
  stopWaiterNotificationRecoveryIfIdle();
}

function stopWaiterNotification(dedupeKey) {
  const entry = waiterRepeatingNotifications.get(dedupeKey);
  if (entry) {
    clearInterval(entry.timer);
    waiterRepeatingNotifications.delete(dedupeKey);
  }
  state.waiterNotifications = state.waiterNotifications.filter(notification => notification.dedupeKey !== dedupeKey);
  stopWaiterNotificationRecoveryIfIdle();
}

async function reconcileWaiterNotifications() {
  const { data: { user }, error: userError } = await client.auth.getUser();
  if (userError) {
    console.warn('[Waiter notification reconciliation]', userError.message);
    return false;
  }
  if (!user) return false;

  const entries = Array.from(waiterRepeatingNotifications.entries());
  const sessionIds = Array.from(new Set(entries
    .filter(([, entry]) => entry.kind === 'session')
    .map(([, entry]) => entry.sessionId)
    .filter(Boolean)));
  const orderIds = Array.from(new Set(entries
    .filter(([, entry]) => entry.kind === 'order')
    .map(([key]) => key.slice(key.lastIndexOf(':') + 1))
    .filter(Boolean)));
  const requestIds = Array.from(new Set(entries
    .filter(([, entry]) => entry.kind === 'service_request')
    .map(([key]) => key.slice(key.lastIndexOf(':') + 1))));
  const paymentIds = Array.from(new Set(entries
    .filter(([, entry]) => entry.kind === 'payment')
    .map(([key]) => key.slice(key.lastIndexOf(':') + 1))));
  const [sessionsResult, ordersResult, requestsResult, paymentsResult] = await Promise.all([
    sessionIds.length
      ? client.from('sessions').select('id').in('id', sessionIds).eq('open', true).is('assigned_waiter_id', null)
      : Promise.resolve({ data: [], error: null }),
    orderIds.length
      ? client.from('orders').select('id').in('id', orderIds).in('status', ['new', 'new_order'])
        .or(`assigned_waiter_id.eq.${user.id},assigned_waiter_id.is.null`)
      : Promise.resolve({ data: [], error: null }),
    requestIds.length
      ? client.from('service_requests').select('id').in('id', requestIds).eq('status', 'pending')
        .or(`assigned_waiter_id.eq.${user.id},assigned_waiter_id.is.null`)
      : Promise.resolve({ data: [], error: null }),
    paymentIds.length
      ? client.from('payments').select('id').in('id', paymentIds).eq('status', 'pending').eq('assigned_waiter_id', user.id)
      : Promise.resolve({ data: [], error: null })
  ]);
  if (sessionsResult.error || ordersResult.error || requestsResult.error || paymentsResult.error) {
    console.warn('[Waiter notification reconciliation]', sessionsResult.error?.message || ordersResult.error?.message || requestsResult.error?.message || paymentsResult.error?.message);
    return false;
  }

  const activeSessionIds = new Set((sessionsResult.data || []).map(row => row.id));
  const activeOrderIds = new Set((ordersResult.data || []).map(row => row.id));
  const activeRequestIds = new Set((requestsResult.data || []).map(row => row.id));
  const activePaymentIds = new Set((paymentsResult.data || []).map(row => row.id));
  const previousNotificationCount = waiterRepeatingNotifications.size;
  for (const [key, entry] of entries) {
    if (entry.kind === 'session') {
      if (entry.sessionId && !activeSessionIds.has(entry.sessionId)) stopWaiterNotification(key);
    } else if (entry.kind === 'order') {
      const orderId = key.slice(key.lastIndexOf(':') + 1);
      if (!activeOrderIds.has(orderId)) stopWaiterNotification(key);
    } else if (entry.kind === 'service_request') {
      const requestId = key.slice(key.lastIndexOf(':') + 1);
      if (!activeRequestIds.has(requestId)) stopWaiterNotification(key);
    } else if (entry.kind === 'payment') {
      const paymentId = key.slice(key.lastIndexOf(':') + 1);
      if (!activePaymentIds.has(paymentId)) stopWaiterNotification(key);
    }
  }
  if (waiterRepeatingNotifications.size < previousNotificationCount) scheduleStaffRefresh('waiter');
  return true;
}

function startWaiterNotificationRecovery() {
  if (waiterNotificationRecoveryTimer || !waiterRepeatingNotifications.size) return;
  waiterNotificationRecoveryTimer = setInterval(async () => {
    if (!waiterRepeatingNotifications.size) {
      stopWaiterNotificationRecoveryIfIdle();
      return;
    }
    if (waiterNotificationRecoveryInFlight) return;
    waiterNotificationRecoveryInFlight = true;
    try {
      await reconcileWaiterNotifications();
    } catch (error) {
      console.error('[Waiter notification reconciliation]', error.message);
    } finally {
      waiterNotificationRecoveryInFlight = false;
    }
  }, 2000);
}

function stopWaiterNotificationRecoveryIfIdle() {
  if (waiterRepeatingNotifications.size || !waiterNotificationRecoveryTimer) return;
  clearInterval(waiterNotificationRecoveryTimer);
  waiterNotificationRecoveryTimer = null;
}

async function hydrateWaiterNotifications() {
  const { data: { user } } = await client.auth.getUser();
  if (!user) return false;
  const { data: presence, error: presenceError } = await client.from('waiter_presence')
    .select('status,last_seen')
    .eq('waiter_id', user.id)
    .maybeSingle();
  if (presenceError) {
    console.warn('[Waiter notification recovery]', presenceError.message);
    return false;
  }
  const lastSeen = Date.parse(presence?.last_seen || '');
  const presenceAge = Date.now() - lastSeen;
  const online = ['available', 'busy'].includes(presenceStatusFromHeartbeat(presence, 0));
  if (!online) return true;

  const [sessionsResult, ordersResult, requestsResult, paymentsResult] = await Promise.all([
    client.from('sessions').select('id,table_id').eq('open', true).is('assigned_waiter_id', null),
    client.from('orders').select('id,table_id,session_id,assigned_waiter_id').in('status', ['new', 'new_order'])
      .or(`assigned_waiter_id.eq.${user.id},assigned_waiter_id.is.null`),
    client.from('service_requests').select('id,table_id,session_id,request_type,assigned_waiter_id').eq('status', 'pending')
      .or(`assigned_waiter_id.eq.${user.id},assigned_waiter_id.is.null`),
    client.from('payments').select('id,table_id,session_id,method,amount,assigned_waiter_id')
      .eq('status', 'pending').eq('assigned_waiter_id', user.id)
  ]);
  for (const [label, result] of [['sessions', sessionsResult], ['orders', ordersResult], ['service requests', requestsResult], ['payments', paymentsResult]]) {
    if (result.error) console.warn(`[Waiter notification recovery: ${label}]`, result.error.message);
  }
  if ([sessionsResult, ordersResult, requestsResult].some(result => result.error)) return false;

  const activeSessionIds = new Set((sessionsResult.data || []).map(row => row.id));
  const activeOrderIds = new Set((ordersResult.data || []).map(row => row.id));
  const activeRequestIds = new Set((requestsResult.data || []).map(row => row.id));
  const activePaymentIds = new Set((paymentsResult.data || []).map(row => row.id));
  const previousNotificationCount = waiterRepeatingNotifications.size;
  for (const [key, entry] of Array.from(waiterRepeatingNotifications.entries())) {
    if (entry.kind === 'session') {
      if (!activeSessionIds.has(entry.sessionId)) stopWaiterNotification(key);
    } else if (entry.kind === 'order') {
      const orderId = key.slice(key.lastIndexOf(':') + 1);
      if (!activeOrderIds.has(orderId)) stopWaiterNotification(key);
    } else if (entry.kind === 'service_request') {
      const requestId = key.slice(key.lastIndexOf(':') + 1);
      if (!activeRequestIds.has(requestId)) stopWaiterNotification(key);
    } else if (entry.kind === 'payment') {
      const paymentId = key.slice(key.lastIndexOf(':') + 1);
      if (!activePaymentIds.has(paymentId)) stopWaiterNotification(key);
    }
  }
  if (waiterRepeatingNotifications.size < previousNotificationCount) scheduleStaffRefresh('waiter');

  (sessionsResult.data || []).forEach(row => {
    const key = `sessions:INSERT:${row.id}`;
    notifyWaiterWork(`New unassigned table ${row.table_id || ''}`, 'A new table is available to accept.', row.id, key, 'session');
  });
  (ordersResult.data || []).forEach(row => {
    const key = `orders:INSERT:${row.id}`;
    notifyWaiterWork(`New order at table ${row.table_id || ''}`, `Order ${String(row.id || '').slice(0,8)}`, row.session_id, key, 'order');
  });
  (requestsResult.data || []).forEach(row => {
    const key = `service_requests:INSERT:${row.id}`;
    notifyWaiterWork(`Service request at table ${row.table_id || ''}`, String(row.request_type || 'Request'), row.session_id, key, 'service_request');
  });
  (paymentsResult.data || []).forEach(row => {
    const key = `payments:INSERT:${row.id}`;
    notifyWaiterWork(
      `Payment pending at table ${row.table_id || ''}`,
      `${String(row.method || '').toUpperCase()} \u00B7 ${money(row.amount)}`,
      row.session_id,
      key,
      'payment'
    );
  });
  return true;
}

async function restoreStaffRoute(role) {
  staffClient = staffClientForRole(role);
  client = staffClient;
  await unsubscribeCustomerRealtime();
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  const user = data.session?.user;
  if (!user || user.is_anonymous) {
    staffLoginView(role);
    return;
  }
  await showStaffDashboard(role, user, true);
}

async function initialize() {
  await setupClient();
  if (!client) { render(`<main><div class="box">Supabase is not configured. See README.md for setup.</div></main>`); return; }
  const path = location.pathname.replace(/\/+$/, '');
  try {
    if (/\/staff\/waiter(?:\/login)?$/.test(path)) await restoreStaffRoute('waiter');
    else if (/\/staff\/admin(?:\/login)?$/.test(path)) await restoreStaffRoute('admin');
    else if (/\/r\/[^/]+\/table\/[^/]+$/.test(path)) await startCustomer();
    else render(`<main><div class="box">Open a Dine Craft table QR route or a staff login route.</div></main>`);
  } catch (error) {
    console.error('[Dine Craft initialization]', error.message);
    render(`<main><div class="box n">Unable to initialize Dine Craft: ${esc(error.message)}</div></main>`);
  }
}

initialize();
