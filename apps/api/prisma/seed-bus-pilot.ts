/**
 * Famba — Idempotent Bus Ticketing Pilot Seed
 *
 * Safe to run on production/staging PostgreSQL: uses upsert / findFirst only and NEVER deletes data.
 * Creates:
 *  - Admin:        admin@famba.co.zw / Password123!
 *  - Bus Operator: ops@zimexpress.co.zw / Password123! (ZimExpress Coaches)
 *  - Conductor:    conductor.tapiwa@famba.co.zw / Password123! (COND-01)
 *  - Passenger:    passenger@famba.co.zw / Password123!
 *  - Coach ZX-01, Route Harare -> Bulawayo (5 stops + USD fare matrix),
 *    and Daily 06:00 rule materialized for the next 7 days assigned to Tapiwa.
 */

import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { PrismaClient, UserRole, CompanyStatus, ServiceCategory } from '@prisma/client';
import { formatIsoDate, materializeScheduleRuleTrips, parseIsoDateUtc } from '../src/services/bus/scheduler';

const prisma = new PrismaClient();

async function main() {
  const passwordHash = await bcrypt.hash('Password123!', 10);

  await prisma.user.upsert({
    where: { email: 'admin@famba.co.zw' },
    update: { status: 'ACTIVE', role: UserRole.ADMIN },
    create: {
      email: 'admin@famba.co.zw',
      password: passwordHash,
      firstName: 'System',
      lastName: 'Admin',
      phone: '+263771000001',
      role: UserRole.ADMIN,
      status: 'ACTIVE',
      isEmailVerified: true,
    },
  });

  const operator = await prisma.user.upsert({
    where: { email: 'ops@zimexpress.co.zw' },
    update: { status: 'ACTIVE', role: UserRole.BUS_OPERATOR },
    create: {
      email: 'ops@zimexpress.co.zw',
      password: passwordHash,
      firstName: 'Blessing',
      lastName: 'Chikwanda',
      phone: '+263772008899',
      role: UserRole.BUS_OPERATOR,
      status: 'ACTIVE',
      isEmailVerified: true,
    },
  });

  const conductorUser = await prisma.user.upsert({
    where: { email: 'conductor.tapiwa@famba.co.zw' },
    update: { status: 'ACTIVE', role: UserRole.BUS_CONDUCTOR },
    create: {
      email: 'conductor.tapiwa@famba.co.zw',
      password: passwordHash,
      firstName: 'Tapiwa',
      lastName: 'Ndlovu',
      phone: '+263771112233',
      role: UserRole.BUS_CONDUCTOR,
      status: 'ACTIVE',
      isEmailVerified: true,
    },
  });

  await prisma.user.upsert({
    where: { email: 'passenger@famba.co.zw' },
    update: { status: 'ACTIVE' },
    create: {
      email: 'passenger@famba.co.zw',
      password: passwordHash,
      firstName: 'Chipo',
      lastName: 'Moyo',
      phone: '+263773124400',
      role: UserRole.CUSTOMER,
      status: 'ACTIVE',
      isEmailVerified: true,
    },
  });

  const company = await prisma.company.upsert({
    where: { slug: 'zimexpress-coaches' },
    update: { status: CompanyStatus.VERIFIED },
    create: {
      ownerId: operator.id,
      name: 'ZimExpress Coaches',
      slug: 'zimexpress-coaches',
      description: 'Intercity luxury coaches across Zimbabwe.',
      phone: '+263772008899',
      email: 'ops@zimexpress.co.zw',
      address: 'Roadport Terminal, Fifth Street',
      city: 'Harare',
      state: 'Harare',
      country: 'ZW',
      categories: [ServiceCategory.BUS_RENTAL],
      status: CompanyStatus.VERIFIED,
    },
  });

  const staff = await prisma.busStaff.upsert({
    where: { companyId_userId: { companyId: company.id, userId: conductorUser.id } },
    update: { isActive: true, employeeCode: 'COND-01' },
    create: {
      companyId: company.id,
      userId: conductorUser.id,
      staffRole: 'CONDUCTOR',
      employeeCode: 'COND-01',
      isActive: true,
    },
  });

  const bus = await prisma.bus.upsert({
    where: { companyId_registrationNumber: { companyId: company.id, registrationNumber: 'AEK 4412' } },
    update: { isActive: true },
    create: {
      companyId: company.id,
      fleetNumber: 'ZX-01',
      registrationNumber: 'AEK 4412',
      name: 'Scania Marcopolo G7 (65-Seater)',
      totalCapacity: 65,
      defaultOnlineSeatCap: 45,
      amenities: ['AC', 'USB Charging', 'Reclining Seats'],
      isActive: true,
    },
  });

  let route = await prisma.busRoute.findUnique({
    where: { companyId_code: { companyId: company.id, code: 'HRE-BYO' } },
    include: { stops: true },
  });

  if (!route) {
    route = await prisma.busRoute.create({
      data: {
        companyId: company.id,
        code: 'HRE-BYO',
        name: 'Harare → Bulawayo',
        isActive: true,
        stops: {
          create: [
            { stopOrder: 0, cityName: 'Harare', boardingPoint: 'Roadport Terminal', offsetMinutes: 0 },
            { stopOrder: 1, cityName: 'Kadoma', boardingPoint: 'Kadoma Total Service Station', offsetMinutes: 110 },
            { stopOrder: 2, cityName: 'Kwekwe', boardingPoint: 'Kwekwe Civic Centre', offsetMinutes: 170 },
            { stopOrder: 3, cityName: 'Gweru', boardingPoint: 'Gweru Kudzanai Rank', offsetMinutes: 230 },
            { stopOrder: 4, cityName: 'Bulawayo', boardingPoint: 'Renkini / City Hall Drop', offsetMinutes: 360 },
          ],
        },
      },
      include: { stops: true },
    });

    const sortedStops = [...route.stops].sort((a, b) => a.stopOrder - b.stopOrder);
    const fareMatrix: Array<[number, number, number]> = [
      [0, 1, 5], [0, 2, 8], [0, 3, 10], [0, 4, 15],
      [1, 2, 4], [1, 3, 6], [1, 4, 12],
      [2, 3, 4], [2, 4, 10],
      [3, 4, 7],
    ];
    for (const [o, d, amt] of fareMatrix) {
      await prisma.busRouteFare.create({
        data: {
          routeId: route.id,
          originStopId: sortedStops[o].id,
          destinationStopId: sortedStops[d].id,
          fareAmount: amt,
          currency: 'USD',
        },
      });
    }
  }

  let rule = await prisma.busScheduleRule.findFirst({
    where: { companyId: company.id, routeId: route.id, isActive: true },
  });

  if (!rule) {
    rule = await prisma.busScheduleRule.create({
      data: {
        companyId: company.id,
        routeId: route.id,
        busId: bus.id,
        defaultConductorId: staff.id,
        name: 'Morning Express 06:00 (Daily)',
        timezone: 'Africa/Harare',
        departureTimeLocal: '06:00',
        recurrenceType: 'DAILY',
        daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
        specificDates: [],
        effectiveFrom: parseIsoDateUtc(formatIsoDate(new Date())),
        horizonDays: 7,
        isActive: true,
      },
    });
  }

  const materialized = await materializeScheduleRuleTrips(prisma, rule.id);

  console.log('\n✅ Famba Bus Pilot Seed Complete!');
  console.log(`   Trips materialized: ${materialized.created} created, ${materialized.skipped} existing`);
  console.log('   Conductor login : conductor.tapiwa@famba.co.zw / Password123!');
  console.log('   Operator login  : ops@zimexpress.co.zw / Password123!');
  console.log('   Passenger login : passenger@famba.co.zw / Password123!');
  console.log('   Admin login     : admin@famba.co.zw / Password123!\n');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
