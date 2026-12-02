import { DeliveryMethod, ShipmentStatus } from '@prisma/client';
import { prisma } from '../../config/prisma';
import { BadRequestError, NotFoundError } from '../../common/errors/AppError';
import { generateRandomToken } from '../../common/utils/crypto';

const METHOD_BASE_FEES_MINOR: Record<DeliveryMethod, number> = {
  STANDARD: 250000, // 2,500 NGN
  EXPRESS: 550000, // 5,500 NGN
  SAME_DAY: 900000, // 9,000 NGN
};

const METHOD_ETA_DAYS: Record<DeliveryMethod, number> = {
  STANDARD: 5,
  EXPRESS: 2,
  SAME_DAY: 0,
};

export function calculateDeliveryFee(params: {
  method: DeliveryMethod;
  totalWeightGrams: number;
  state: string;
}): { feeMinor: number; estimatedDeliveryAt: Date } {
  const baseFee = METHOD_BASE_FEES_MINOR[params.method];
  const extraKg = Math.max(0, Math.ceil((params.totalWeightGrams - 1000) / 1000));
  const weightSurcharge = extraKg * 50000; // 500 NGN per extra kg
  const isMetro = ['lagos', 'abuja', 'fct'].includes(params.state.trim().toLowerCase());
  const zoneSurcharge = isMetro ? 0 : 150000;

  if (params.method === DeliveryMethod.SAME_DAY && !isMetro) {
    throw new BadRequestError('Same-day delivery is only available in Lagos and Abuja');
  }

  const eta = new Date();
  const days = METHOD_ETA_DAYS[params.method];
  if (days === 0) {
    eta.setHours(eta.getHours() + 8);
  } else {
    eta.setDate(eta.getDate() + days);
  }

  return {
    feeMinor: baseFee + weightSurcharge + zoneSurcharge,
    estimatedDeliveryAt: eta,
  };
}

export function generateTrackingNumber(): string {
  return `CMX-${generateRandomToken(4).toUpperCase()}`;
}

const ALLOWED_SHIPMENT_TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  PENDING: [ShipmentStatus.PACKED],
  PACKED: [ShipmentStatus.IN_TRANSIT],
  IN_TRANSIT: [ShipmentStatus.OUT_FOR_DELIVERY, ShipmentStatus.DELIVERED],
  OUT_FOR_DELIVERY: [ShipmentStatus.DELIVERED],
  DELIVERED: [],
};

export async function updateShipmentStatus(
  orderId: string,
  nextStatus: ShipmentStatus,
  note?: string,
  location?: string
) {
  const shipment = await prisma.shipment.findUnique({ where: { orderId } });
  if (!shipment) throw new NotFoundError('Shipment not found for this order');

  if (!ALLOWED_SHIPMENT_TRANSITIONS[shipment.status].includes(nextStatus)) {
    throw new BadRequestError(
      `Invalid shipment transition from ${shipment.status} to ${nextStatus}`
    );
  }

  const events = Array.isArray(shipment.trackingEvents) ? [...shipment.trackingEvents] : [];
  events.push({
    status: nextStatus,
    note: note ?? `Shipment marked as ${nextStatus}`,
    location: location ?? 'Fulfillment Hub',
    timestamp: new Date().toISOString(),
  });

  return prisma.shipment.update({
    where: { id: shipment.id },
    data: {
      status: nextStatus,
      trackingEvents: events,
      ...(nextStatus === ShipmentStatus.IN_TRANSIT ? { shippedAt: new Date() } : {}),
      ...(nextStatus === ShipmentStatus.DELIVERED ? { deliveredAt: new Date() } : {}),
    },
  });
}
