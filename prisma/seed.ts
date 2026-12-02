import { PrismaClient, UserRole, DiscountType } from '@prisma/client';
import bcrypt from 'bcryptjs';

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const passwordHash = await bcrypt.hash('Password123!', 10);

  const admin = await prisma.user.upsert({
    where: { email: 'admin@commercex.dev' },
    update: {},
    create: {
      email: 'admin@commercex.dev',
      passwordHash,
      firstName: 'Platform',
      lastName: 'Admin',
      role: UserRole.ADMIN,
      isEmailVerified: true,
    },
  });

  const seller = await prisma.user.upsert({
    where: { email: 'seller@commercex.dev' },
    update: {},
    create: {
      email: 'seller@commercex.dev',
      passwordHash,
      firstName: 'Ada',
      lastName: 'Merchant',
      role: UserRole.SELLER,
      isEmailVerified: true,
    },
  });

  const customer = await prisma.user.upsert({
    where: { email: 'customer@commercex.dev' },
    update: {},
    create: {
      email: 'customer@commercex.dev',
      passwordHash,
      firstName: 'Tunde',
      lastName: 'Buyer',
      role: UserRole.CUSTOMER,
      isEmailVerified: true,
    },
  });

  const electronics = await prisma.category.upsert({
    where: { slug: 'electronics' },
    update: {},
    create: {
      name: 'Electronics',
      slug: 'electronics',
      description: 'Consumer electronics, audio, and accessories',
    },
  });

  const audio = await prisma.category.upsert({
    where: { slug: 'headphones-audio' },
    update: {},
    create: {
      name: 'Headphones & Audio',
      slug: 'headphones-audio',
      description: 'Wireless earbuds and studio headphones',
      parentId: electronics.id,
    },
  });

  const apparel = await prisma.category.upsert({
    where: { slug: 'apparel' },
    update: {},
    create: {
      name: 'Apparel',
      slug: 'apparel',
      description: 'Everyday essentials and streetwear',
    },
  });

  await prisma.product.upsert({
    where: { slug: 'commercex-anc-headphones' },
    update: {},
    create: {
      sellerId: seller.id,
      categoryId: audio.id,
      name: 'CommerceX Studio ANC Headphones',
      slug: 'commercex-anc-headphones',
      description: 'Active noise-cancelling wireless headphones with 40h battery life.',
      brand: 'CommerceX Audio',
      images: {
        create: [
          {
            url: 'https://cdn.commercex.dev/products/anc-headphones-black.jpg',
            altText: 'Studio ANC Headphones Matte Black',
            isPrimary: true,
            sortOrder: 0,
          },
        ],
      },
      variants: {
        create: [
          {
            sku: 'CX-ANC-BLK',
            name: 'Matte Black',
            attributes: { color: 'Black', connectivity: 'Bluetooth 5.3' },
            priceMinor: 8500000, // 85,000.00 NGN
            weightGrams: 320,
            stockQuantity: 25,
            lowStockThreshold: 5,
          },
          {
            sku: 'CX-ANC-SLV',
            name: 'Silver Mist',
            attributes: { color: 'Silver', connectivity: 'Bluetooth 5.3' },
            priceMinor: 8800000,
            weightGrams: 320,
            stockQuantity: 12,
            lowStockThreshold: 5,
          },
        ],
      },
    },
  });

  await prisma.product.upsert({
    where: { slug: 'essential-heavyweight-tee' },
    update: {},
    create: {
      sellerId: seller.id,
      categoryId: apparel.id,
      name: 'Essential Heavyweight T-Shirt',
      slug: 'essential-heavyweight-tee',
      description: '280gsm organic combed cotton crewneck t-shirt.',
      brand: 'CommerceX Basics',
      variants: {
        create: [
          {
            sku: 'CX-TEE-BLK-M',
            name: 'Black / Medium',
            attributes: { color: 'Black', size: 'M' },
            priceMinor: 1500000,
            weightGrams: 280,
            stockQuantity: 50,
            lowStockThreshold: 10,
          },
          {
            sku: 'CX-TEE-BLK-L',
            name: 'Black / Large',
            attributes: { color: 'Black', size: 'L' },
            priceMinor: 1500000,
            weightGrams: 300,
            stockQuantity: 4,
            lowStockThreshold: 5,
          },
        ],
      },
    },
  });

  await prisma.discountCode.upsert({
    where: { code: 'WELCOME10' },
    update: {},
    create: {
      code: 'WELCOME10',
      description: '10% off orders above 10,000 NGN',
      type: DiscountType.PERCENTAGE,
      value: 10,
      minOrderMinor: 1000000,
      maxUses: 500,
      isActive: true,
    },
  });

  await prisma.shippingAddress.upsert({
    where: { id: '11111111-1111-1111-1111-111111111111' },
    update: {},
    create: {
      id: '11111111-1111-1111-1111-111111111111',
      userId: customer.id,
      label: 'Home',
      fullName: 'Tunde Buyer',
      phone: '+2348012345678',
      addressLine1: '14 Admiralty Way, Lekki Phase 1',
      city: 'Lagos',
      state: 'Lagos',
      country: 'NG',
      postalCode: '105102',
      isDefault: true,
    },
  });

  console.log('Seeded users:', {
    admin: admin.email,
    seller: seller.email,
    customer: customer.email,
  });
}

main()
  .catch((error) => {
    console.error('Seed failed:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
