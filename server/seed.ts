import './env.ts';
import bcrypt from 'bcryptjs';
import crypto from 'node:crypto';
import { openDb, DB_FILE } from './db.ts';
import { randomBarcode } from './logic.ts';
import { FORM_TSHIRT_SIZES, GENDER, type Participant, type User } from '../shared/types.ts';

const db = await openDb();
const hash = (p: string) => bcrypt.hashSync(p, 10);

const users: User[] = [
  { id: crypto.randomUUID(), username: 'admin', passwordHash: hash('admin123'), role: 'admin' },
  { id: crypto.randomUUID(), username: 'volunteer1', passwordHash: hash('volunteer123'), role: 'volunteer', disabled: false },
  { id: crypto.randomUUID(), username: 'volunteer2', passwordHash: hash('volunteer123'), role: 'volunteer', disabled: false },
  { id: crypto.randomUUID(), username: 'vendor1', passwordHash: hash('vendor123'), role: 'vendor', disabled: false },
];

const names = [
  'Aarav Sharma', 'Priya Nair', 'Rahul Verma', 'Ananya Iyer', 'Vikram Rao', 'Sneha Patel', 'Karthik Raj',
  'Divya Menon', 'Arjun Reddy', 'Meera Krishnan', 'Rohan Gupta', 'Lakshmi Subramanian', 'Aditya Joshi',
  'Kavya Pillai', 'Siddharth Das', 'Nisha Kapoor', 'Manoj Kumar', 'Pooja Hegde', 'Ravi Shankar',
  'Deepa Bhat', 'Harish Babu', 'Swathi Rao', 'Naveen Prasad', 'Anjali Singh', 'Gokul Murali',
];

const now = Date.now();
const iso = (minsAgo: number) => new Date(now - minsAgo * 60_000).toISOString();
const used = new Set<string>();

const participants: Participant[] = names.map((name, i) => {
  let barcode = randomBarcode();
  while (used.has(barcode)) barcode = randomBarcode();
  used.add(barcode);
  const p: Participant = {
    id: crypto.randomUUID(),
    barcode,
    name,
    email: '',
    phone: `98400${String(10000 + i).padStart(5, '0')}`,
    tshirtSize: FORM_TSHIRT_SIZES[i % FORM_TSHIRT_SIZES.length],
    dob: `${1970 + i}-0${1 + (i % 9)}-1${i % 10}`,
    age: 2026 - (1970 + i) - 1,
    gender: GENDER[i % GENDER.length],
    emergencyName: 'Family',
    emergencyPhone: `97100${String(10000 + i).padStart(5, '0')}`,
    submittedAt: iso(60 * 24 * 7 - i * 30),
  };
  // 0–9: nothing issued, 10–17: T-shirt only, 18–24: both issued
  if (i >= 10) {
    p.tshirtIssuedAt = iso(90 - i);
    p.tshirtIssuedBy = i % 2 ? 'volunteer1' : 'volunteer2';
  }
  if (i >= 18) {
    p.certificateIssuedAt = iso(40 - i);
    p.certificateIssuedBy = i % 2 ? 'volunteer2' : 'volunteer1';
  }
  return p;
});

const duplicates = [
  { id: crypto.randomUUID(), email: '', name: participants[0].name, phone: participants[0].phone, attemptedAt: iso(300) },
  { id: crypto.randomUUID(), email: '', name: 'Someone Else', phone: participants[3].phone, attemptedAt: iso(120) },
];

// Sample test advertisement (random poster + link) so you can test the ad bars right away.
const sampleImage = 'data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNDAwIiBoZWlnaHQ9IjIwMCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48cmVjdCB3aWR0aD0iMTAwJSIgaGVpZ2h0PSIxMDAlIiBmaWxsPSIjMTJiNzZhIi8+PHRleHQgeD0iNTAlIiB5PSI1MCUiIGR5PSIuM2VtIiB0ZXh0LWFuY2hvcj0ibWlkZGxlIiBmaWxsPSIjd2hpdGUiIGZvbnQtZmFtaWx5PSJzYW5zLXNlcmlmIiBmb250LXNpemU9IjI0Ij5UZXN0IFBvc3RlcjwvdGV4dD48L3N2Zz4=';

const advertisements = [
  {
    id: crypto.randomUUID(),
    imageUrl: sampleImage,
    linkUrl: 'https://example.com/test-offer',
    duration: 10,
    active: true,
    createdAt: new Date().toISOString(),
  },
];

db.data = { users, participants, duplicates, advertisements };
await db.write();
console.log(`Seeded ${participants.length} participants, ${users.length} users, ${duplicates.length} duplicate attempts → ${DB_FILE}`);
