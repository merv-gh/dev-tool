create table orders (order_id text primary key, status text not null);
create table approvals (order_id text primary key, permitted boolean not null);
