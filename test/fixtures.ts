export const ORDERS_CSV = `id,customer,region,amount,placed_on
1,alice,west,120.50,2024-01-03
2,bob,east,35.00,2024-01-04
3,carol,west,410.25,2024-01-09
4,alice,west,15.75,2024-02-01
5,dave,north,99.99,2024-02-11
6,bob,east,250.00,2024-02-15
7,erin,"south, coastal",64.10,2024-03-02
`;

export const USERS = [
  { id: 'alice', name: 'Alice Ng', tags: ['vip', 'beta'], address: { city: 'Portland', zip: '97201' } },
  { id: 'bob', name: 'Bob Ortiz', tags: [], address: { city: 'Boston', zip: '02108' } },
  { id: 'carol', name: 'Carol Diaz', tags: ['vip'], address: { city: 'Seattle', zip: '98101' } },
  { id: 'dave', name: 'Dave Kim', tags: ['beta'], address: { city: 'Fargo', zip: '58102' } },
];

export const EVENTS_JSONL = [
  { ts: '2024-03-01T10:00:00Z', type: 'login', user: 'alice' },
  { ts: '2024-03-01T10:05:00Z', type: 'purchase', user: 'alice', amount: 20 },
  { ts: '2024-03-01T11:00:00Z', type: 'login', user: 'bob' },
  { ts: '2024-03-02T09:30:00Z', type: 'error', user: 'bob', detail: { code: 500, msg: 'timeout' } },
].map((e) => JSON.stringify(e)).join('\n') + '\n';

export const LOG_TEXT = `2024-03-01 10:00:01 INFO  server started port=8080
2024-03-01 10:00:05 WARN  slow request path=/api/users ms=1200
2024-03-01 10:01:00 ERROR db timeout path=/api/orders
2024-03-01 10:02:30 INFO  request path=/api/users ms=40
2024-03-01 10:03:00 ERROR db timeout path=/api/orders
2024-03-01 10:04:00 INFO  request path=/health ms=1
`;
