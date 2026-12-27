import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main() {
  const adminEmail = process.env.SEED_ADMIN_EMAIL;
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  // Sin contraseñas escritas en el código: cualquiera con acceso al repositorio las conocería.
  if (!adminEmail || !adminPassword) throw new Error('Definir SEED_ADMIN_EMAIL y SEED_ADMIN_PASSWORD (solo bases locales; en Vercel, OWNER_EMAIL)');
  const adminRole = 'SUPERADMIN';
  const adminName = 'Admin NativaGo';
  const saltRounds = 10;
  const hashedPassword = await bcrypt.hash(adminPassword, saltRounds);

  await prisma.user.upsert({
    where: { email: adminEmail },
    update: {},
    create: {
      email: adminEmail,
      password: hashedPassword,
      role: adminRole,
      name: adminName,
    },
  });

  console.log('✔️ Admin user ensured');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
