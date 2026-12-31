const AppError = require('../utils/appError');
const {
  serializeOrder,
  serializeOrderTracking,
  serializeCustomerPaymentSummary,
  serializeReservationSummary,
} = require('../utils/commerceSerializers');

const ACTIVE_FULFILLMENT_STATUSES = Object.freeze([
  'awaiting_payment',
  'order_received',
  'in_kitchen',
  'sent_to_delivery',
]);
const HISTORY_FULFILLMENT_STATUSES = Object.freeze(['delivered', 'cancelled']);

function createCustomerOrderQueryService({
  OrderModel,
  PaymentModel,
  ReservationModel,
  IngredientModel,
}) {
  async function listCustomerOrders({ customerId, scope = 'all', page = 1, limit = 10 }) {
    const filter = { customer: customerId };
    if (scope === 'active') {
      filter.fulfillmentStatus = { $in: ACTIVE_FULFILLMENT_STATUSES };
    } else if (scope === 'history') {
      filter.fulfillmentStatus = { $in: HISTORY_FULFILLMENT_STATUSES };
    }

    const skip = (page - 1) * limit;
    const [total, docs] = await Promise.all([
      OrderModel.countDocuments(filter),
      OrderModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    return {
      items: docs.map(serializeOrder),
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async function getCustomerOrderDetail({ orderId, requesterId, requesterRole, now = new Date() }) {
    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const isOwner = String(order.customer) === String(requesterId);
    const isAdmin = requesterRole === 'admin';
    if (!isOwner && !isAdmin) {
      throw new AppError(403, 'You do not have permission to view this order.', {
        code: 'FORBIDDEN',
      });
    }

    const [latestPayment, reservation] = await Promise.all([
      PaymentModel.findOne({ order: order._id }).sort({ createdAt: -1 }).lean(),
      ReservationModel.findOne({ order: order._id }).lean(),
    ]);

    const ingredientNameById = new Map();
    if (reservation && Array.isArray(reservation.items) && reservation.items.length > 0 && IngredientModel) {
      const ingIds = reservation.items.map((i) => i.ingredient).filter(Boolean);
      const ings = await IngredientModel.find({ _id: { $in: ingIds } })
        .select('_id name')
        .lean();
      for (const ing of ings) {
        ingredientNameById.set(String(ing._id), ing.name);
      }
    }

    return {
      order: serializeOrder(order),
      paymentSummary: serializeCustomerPaymentSummary(latestPayment),
      reservationSummary: serializeReservationSummary(reservation, {
        ingredientNameById,
        now,
      }),
    };
  }

  async function trackOrderByNumber({ orderNumber, requesterId, requesterRole }) {
    const normalized = String(orderNumber || '').trim().toUpperCase();
    const order = await OrderModel.findOne({ orderNumber: normalized }).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const isOwner = String(order.customer) === String(requesterId);
    const isAdmin = requesterRole === 'admin';
    if (!isOwner && !isAdmin) {
      throw new AppError(403, 'You do not have permission to track this order.', {
        code: 'FORBIDDEN',
      });
    }

    return serializeOrderTracking(order);
  }

  return {
    listCustomerOrders,
    getCustomerOrderDetail,
    trackOrderByNumber,
  };
}

module.exports = {
  ACTIVE_FULFILLMENT_STATUSES,
  HISTORY_FULFILLMENT_STATUSES,
  createCustomerOrderQueryService,
};
