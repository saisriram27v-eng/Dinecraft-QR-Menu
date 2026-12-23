-- Run in the dedicated Dine Craft Supabase project only.
create extension if not exists pgcrypto;

create table if not exists public.restaurants (
  id uuid primary key default gen_random_uuid(), slug text unique not null, name text not null,
  settings jsonb not null default '{}'::jsonb, created_at timestamptz not null default now()
);
create table if not exists public.tables (
  id text not null, restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  name text, primary key (restaurant_id, id)
);
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('customer','waiter','admin')),
  name text, phone text, created_at timestamptz not null default now()
);
create table if not exists public.menu_items (
  id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  name text not null, category text, price numeric not null check (price >= 0), veg boolean default true,
  available boolean not null default true
);
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(), restaurant_id uuid not null references public.restaurants(id),
  table_id text not null, customer_id uuid not null references public.profiles(id),
  assigned_waiter_id uuid references public.profiles(id), status text not null default 'new',
  notes text, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(), order_id uuid not null references public.orders(id) on delete cascade,
  menu_item_id uuid references public.menu_items(id), name text not null, price numeric not null, quantity integer not null check(quantity > 0)
);

create or replace function public.has_role(required text)
returns boolean language sql stable security definer set search_path=public as $$
  select exists(select 1 from public.profiles where id=auth.uid() and role=required);
$$;

alter table public.restaurants enable row level security;
alter table public.tables enable row level security;
alter table public.profiles enable row level security;
alter table public.menu_items enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;

create policy "public restaurant menu" on public.restaurants for select using (true);
create policy "public tables" on public.tables for select using (true);
create policy "public available menu" on public.menu_items for select using (available);

create policy "profiles read own" on public.profiles for select using (id=auth.uid());
create policy "customers update own profile" on public.profiles for update using (id=auth.uid()) with check (id=auth.uid() and role='customer');
create policy "customers insert own profile" on public.profiles for insert with check (id=auth.uid() and role='customer');
create policy "staff read own" on public.profiles for select using (id=auth.uid());
create policy "admins read profiles" on public.profiles for select using (has_role('admin'));
create policy "waiters read assigned customer profiles" on public.profiles for select using (
  has_role('waiter') and exists (
    select 1 from public.orders o where o.assigned_waiter_id=auth.uid() and o.customer_id=profiles.id
  )
);

create policy "admins manage restaurants" on public.restaurants for all using (has_role('admin')) with check (has_role('admin'));
create policy "admins manage tables" on public.tables for all using (has_role('admin')) with check (has_role('admin'));
create policy "admins manage menu" on public.menu_items for all using (has_role('admin')) with check (has_role('admin'));

create policy "customers own orders" on public.orders for select using (customer_id=auth.uid());
create policy "waiters assigned orders" on public.orders for select using (assigned_waiter_id=auth.uid() and has_role('waiter'));
create policy "admins all orders" on public.orders for all using (has_role('admin')) with check (has_role('admin'));
create policy "customers create own orders" on public.orders for insert with check (
  customer_id=auth.uid() and has_role('customer') and
  exists(select 1 from public.tables t where t.restaurant_id=orders.restaurant_id and t.id=orders.table_id)
);
create policy "waiters update assigned orders" on public.orders for update using (assigned_waiter_id=auth.uid() and has_role('waiter')) with check (assigned_waiter_id=auth.uid());

create policy "customers own order items" on public.order_items for select using (
  exists(select 1 from public.orders o where o.id=order_items.order_id and o.customer_id=auth.uid())
);
create policy "customers create own order items" on public.order_items for insert with check (
  exists(select 1 from public.orders o where o.id=order_items.order_id and o.customer_id=auth.uid())
);
create policy "waiters assigned order items" on public.order_items for select using (
  exists(select 1 from public.orders o where o.id=order_items.order_id and o.assigned_waiter_id=auth.uid() and has_role('waiter'))
);
create policy "admins all order items" on public.order_items for all using (has_role('admin')) with check (has_role('admin'));

insert into public.restaurants(slug,name) values ('dine-craft','Dine Craft') on conflict do nothing;

create or replace function public.handle_new_auth_user()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  insert into public.profiles(id,role) values (new.id,'customer') on conflict(id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_auth_user();
