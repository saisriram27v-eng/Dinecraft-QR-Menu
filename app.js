const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const money = n => `₹${Number(n || 0).toFixed(2)}`;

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

const configured = window.SUPABASE_URL && window.SUPABASE_ANON_KEY && window.supabase;
let client = null;
const state = { view: 'customer', customer: null, profile: null, cart: {}, tableId: null, restaurant: null, menu: MENU, orders: [], realtime: null, staffRealtime: null };

function setupClient() {
  if (!configured) return null;
  client = window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  return client;
}

function render(html) { $('a').innerHTML = html; }
function restaurantName() { return state.restaurant?.name || 'Dine Craft'; }

function customerRoute() {
  const path = location.pathname.replace(/\/+$/, '');
  const match = path.match(/\/r\/[^/]+\/table\/([^/]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

async function ensureAnonCustomer() {
  const { data: session } = await client.auth.getSession();
  if (!session.session) await client.auth.signInAnonymously();
}

async function loadCustomerProfile() {
  const user = (await client.auth.getUser()).data.user;
  if (!user) return null;
  const { data } = await client.from('profiles').select('id,name,phone,role').eq('id', user.id).maybeSingle();
  return data;
}

async function customerLogin() {
  const name = $('customerName').value.trim();
  const phone = $('customerPhone').value.trim();
  if (name.length < 2) return alert('Please enter your name.');
  if (!/^[6-9]\d{9}$/.test(phone.replace(/\D/g, '').slice(-10))) return alert('Please enter a valid 10-digit mobile number.');
  await ensureAnonCustomer();
  const user = (await client.auth.getUser()).data.user;
  const { error } = await client.from('profiles').upsert({ id: user.id, name, phone, role: 'customer' }, { onConflict: 'id' });
  if (error) return alert(error.message);
  state.profile = await loadCustomerProfile();
  state.view = 'customer';
  await loadCustomerData();
  renderCustomer();
  subscribe();
}

async function loadCustomerData() {
  const user = (await client.auth.getUser()).data.user;
  const { data: restaurant } = await client.from('restaurants').select('*').eq('slug', 'dine-craft').maybeSingle();
  state.restaurant = restaurant;
  const { data: menu } = await client.from('menu_items').select('*').eq('restaurant_id', restaurant?.id).eq('available', true);
  if (menu?.length) state.menu = menu;
  const { data: orders } = await client.from('orders').select('*, order_items(*)').eq('customer_id', user.id).eq('table_id', state.tableId).order('created_at', { ascending: false });
  state.orders = orders || [];
}

async function placeOrder() {
  const entries = Object.entries(state.cart).filter(([, quantity]) => quantity > 0);
  if (!entries.length) return;
  const user = (await client.auth.getUser()).data.user;
  const { data: order, error } = await client.from('orders').insert({
    restaurant_id: state.restaurant.id, table_id: state.tableId, customer_id: user.id,
    status: 'new', notes: $('orderNote')?.value || ''
  }).select('id').single();
  if (error) return alert(error.message);
  const items = entries.map(([id, quantity]) => {
    const item = state.menu.find(x => String(x.id) === id);
    return { order_id: order.id, menu_item_id: typeof item.id === 'string' && item.id.includes('-') ? item.id : null, name: item.name, price: item.price, quantity };
  });
  const { error: itemsError } = await client.from('order_items').insert(items);
  if (itemsError) return alert(itemsError.message);
  state.cart = {};
  await loadCustomerData();
  renderCustomer();
}

function subscribe() {
  if (state.realtime || !client) return;
  state.realtime = client.channel('customer-orders')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, async () => { await loadCustomerData(); renderCustomer(); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, async () => { await loadCustomerData(); renderCustomer(); })
    .subscribe();
}

function renderCustomer(category = null) {
  const categories = [...new Set(state.menu.map(item => item.category || item.category_name).filter(Boolean))];
  const activeCategory = category && categories.includes(category) ? category : categories[0];
  const visible = activeCategory ? state.menu.filter(item => (item.category || item.category_name) === activeCategory) : state.menu;
  const cartEntries = Object.entries(state.cart).filter(([, quantity]) => quantity > 0);
  const cartTotal = cartEntries.reduce((sum, [id, quantity]) => {
    const item = state.menu.find(x => String(x.id) === id);
    return sum + (item ? Number(item.price) * quantity : 0);
  }, 0);
  const menuHtml = visible.map(item => `
    <div class="row"><span class="pic">${esc(item.emoji || (item.veg ? '🌿' : '🍽️'))}</span>
      <span style="flex:1"><b>${esc(item.name)}</b><br><small>${esc(item.category || item.category_name || '')}</small><br>${money(item.price)}</span>
      <span>${state.cart[item.id] ? `<button onclick="changeCart('${esc(item.id)}',-1)">−</button> ${state.cart[item.id]} ` : ''}<button class="p" onclick="changeCart('${esc(item.id)}',1)">Add</button></span>
    </div>`).join('');
  const cartHtml = cartEntries.map(([id, quantity]) => {
    const item = state.menu.find(x => String(x.id) === id);
    return item ? `<div class="row">${quantity} × ${esc(item.name)} <b>${money(item.price * quantity)}</b></div>` : '';
  }).join('');
  const ordersHtml = state.orders.map(order => `
    <div class="box"><b>Order #${esc(String(order.id).slice(0,8))}</b> — ${esc(order.status)}
      ${(order.order_items || []).map(line => `<div>${line.quantity} × ${esc(line.name)}</div>`).join('')}
    </div>`).join('') || '<p>No orders yet.</p>';
  render(`<header><b>${esc(restaurantName())}</b><span>Table ${esc(state.tableId)}</span></header><main>
    <h1>${esc(restaurantName())}, table ${esc(state.tableId)}</h1>
    <div class="tabs">${categories.map(c => `<button class="${c === activeCategory ? 'on' : ''}" onclick="renderCustomer(${JSON.stringify(c).replace(/"/g, '&quot;')})">${esc(c)}</button>`).join('')}</div>
    ${menuHtml || '<p>No menu items are available.</p>'}
    <div class="box"><h2>Your cart</h2>${cartHtml || '<p>Your cart is empty.</p>'}<h3>${money(cartTotal)}</h3>
      <input id="orderNote" placeholder="Special instructions" style="width:100%">
      ${cartEntries.length ? '<button class="p" onclick="placeOrder()">Place order</button>' : ''}
    </div><h2>My orders</h2>${ordersHtml}</main>`);
}

function changeCart(id, delta) {
  state.cart[id] = (state.cart[id] || 0) + delta;
  if (state.cart[id] <= 0) delete state.cart[id];
  renderCustomer();
}

function customerRegistration() {
  render(`<header><b>${esc(restaurantName())}</b><span>Table ${esc(state.tableId)}</span></header><main><h1>Welcome to ${esc(restaurantName())}</h1><div class="box"><p>Table ${esc(state.tableId)}. Please tell us who is ordering.</p><p><input id="customerName" placeholder="Your name" autocomplete="name"></p><p><input id="customerPhone" type="tel" placeholder="Mobile number" autocomplete="tel"></p><button class="p" onclick="customerLogin()">View menu</button></div></main>`);
}

async function startCustomer() {
  state.tableId = customerRoute();
  if (!state.tableId) { render(`<main><div class="box">Invalid table QR route.</div></main>`); return; }
  if (!client) { render(`<main><div class="box">Supabase is not configured. See README.md for setup.</div></main>`); return; }
  await ensureAnonCustomer();
  state.profile = await loadCustomerProfile();
  await loadCustomerData();
  if (!state.profile?.name || !state.profile?.phone) customerRegistration();
  else { renderCustomer(); subscribe(); }
}

async function staffLogin(role) {
  const usernameInput = $(`${role}Username`);
  const passwordInput = $(`${role}Password`);
  const username = usernameInput?.value.trim().toLowerCase() || '';
  const password = passwordInput?.value || '';
  if (!username || !password) return alert('Enter your username and password.');
  const { data: resolvedEmail, error: resolveError } = await client.rpc('resolve_staff_username', { p_username: username, p_role: role });
  console.info('[Dine Craft staff login]', { username, resolvedEmail: typeof resolvedEmail === 'string' ? resolvedEmail : null, role, resolverErrorCode: resolveError?.code || null, resolverErrorMessage: resolveError?.message || null });
  if (resolveError) return alert(`Username lookup failed: ${resolveError.message}`);
  if (!resolvedEmail) return alert('Username is not mapped for this login.');
  const email = String(resolvedEmail).trim();
  if (!email) return alert('Username lookup returned an empty account.');
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  console.info('[Dine Craft staff auth]', { username, resolvedEmail: email, role, authErrorCode: error?.code || null, authErrorMessage: error?.message || null });
  if (error) return alert(`Authentication failed: ${error.message}`);
  if (!data?.user) return alert('Authentication succeeded without a user session. Please try again.');
  const { data: profile, error: profileError } = await client.from('profiles').select('role,name').eq('id', data.user.id).maybeSingle();
  if (profileError) return alert(`Profile/RLS lookup failed: ${profileError.message}`);
  if (!profile) return alert('No profile is available for this account.');
  if (profile.role !== role) {
    await client.auth.signOut();
    return alert(`This account is not authorized as ${role}.`);
  }
  if (role === 'admin') await renderAdmin();
  else await renderWaiter();
}

function staffLoginView(role) {
  const title = role === 'admin' ? 'Admin' : 'Waiter';
  render(`<main><h1>${title} login</h1><div class="box">
    <p><input id="${role}Username" placeholder="Username" autocapitalize="none" autocomplete="username"></p>
    <p><input id="${role}Password" type="password" placeholder="Password" autocomplete="current-password"></p>
    <button class="p" onclick="staffLogin('${role}')">Log in</button></div></main>`);
}

async function renderWaiter() {
  const user = (await client.auth.getUser()).data.user;
  const { data: orders } = await client.from('orders').select('*, order_items(*), profiles:customer_id(name,phone)').eq('assigned_waiter_id', user.id).order('created_at', { ascending: false });
  render(`<header><b>Waiter</b><button onclick="staffLogout()">Log out</button></header><main><h1>My assigned orders</h1>${(orders || []).map(o => `
    <div class="box"><b>Table ${esc(o.table_id)}</b> — ${esc(o.status)}<br>
      ${(o.order_items || []).map(i => `${i.quantity} × ${esc(i.name)}`).join('<br>')}
    </div>`).join('') || '<p>No assigned orders.</p>'}</main>`);
  subscribeStaff('waiter');
}

async function renderAdmin() {
  const { data: orders } = await client.from('orders').select('*, order_items(*), profiles:customer_id(name,phone)').order('created_at', { ascending: false });
  render(`<header><b>Admin</b><button onclick="staffLogout()">Log out</button></header><main><h1>Admin</h1>
    <div class="tabs"><button class="on">Orders</button></div>
    ${(orders || []).map(o => `<div class="box"><b>Table ${esc(o.table_id)}</b> — ${esc(o.status)}<br>${(o.order_items || []).map(i => `${i.quantity} × ${esc(i.name)}`).join('<br>')}</div>`).join('') || '<p>No orders.</p>'}
    <p>Use the Supabase project dashboard to manage restaurant settings, menu, tables, waiters and reports.</p></main>`);
  subscribeStaff('admin');
}

async function staffLogout() { await client.auth.signOut(); location.reload(); }

function subscribeStaff(role) {
  if (state.staffRealtime) client.removeChannel(state.staffRealtime);
  state.staffRealtime = client.channel(`dine-craft-${role}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => role === 'admin' ? renderAdmin() : renderWaiter())
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, () => role === 'admin' ? renderAdmin() : renderWaiter())
    .subscribe();
}

async function initialize() {
  setupClient();
  if (!client) { render(`<main><div class="box">Supabase is not configured. See README.md for setup.</div></main>`); return; }
  const path = location.pathname.replace(/\/+$/, '');
  if (/\/staff\/waiter\/login$/.test(path)) staffLoginView('waiter');
  else if (/\/staff\/admin\/login$/.test(path)) staffLoginView('admin');
  else if (/\/r\/[^/]+\/table\/[^/]+$/.test(path)) startCustomer();
  else render(`<main><div class="box">Open a Dine Craft table QR route or a staff login route.</div></main>`);
}

initialize();
