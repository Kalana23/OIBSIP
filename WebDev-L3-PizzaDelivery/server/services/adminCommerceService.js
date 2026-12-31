const AppError = require('../utils/appError');
const {
  serializeOrder,
  serializeAdminPayment,
  serializeReservationSummary,
  serializeOrderStockMovement,
} = require('../utils/commerceSerializers');

const ALERT_RECONCILIATION_STATUSES = Object.freeze([
  'late_payment_refund_required',
  'duplicate_payment_refund_required',
  'payment_state_uncertain',
]);

function escapeRegexLiteral(text) {
  return String(text || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function createAdminCommerceService({
  OrderModel,
  PaymentModel,
  ReservationModel,
  IngredientModel,
  StockMovementModel,
}) {
  /**
   * Authoritative global commerce overview aggregates.
   * Revenue accounting rules:
   * - verifiedRevenuePaise = sum of Order.totalAmount for confirmed paid non-cancelled orders
   *   (excludes unpaid orders, refunded orders, cancelled late payments, and NEVER counts duplicate captures).
   * - processedRefundsPaise = sum of primary Payment.refundAmount where verificationStatus='refunded' & refundStatus='processed'.
   * - unresolvedLatePaymentPaise = sum of Payment.amount where reconciliationStatus='late_payment_refund_required'.
   * - unresolvedDuplicateCapturePaise = sum of unrefunded secondaryCapturedPaymentIds amounts.
   */
  async function getCommerceOverview({ now = new Date() } = {}) {
    const [
      activeOrdersCount,
      awaitingPaymentCount,
      paidOrdersCount,
      verifiedRevenueAgg,
      processedRefundsAgg,
      unresolvedLateAgg,
      unresolvedDupAgg,
      activeReservationsCount,
      expiredActiveReservationsCount,
      alertOrderIds,
      alertPaymentOrderIds,
    ] = await Promise.all([
      OrderModel.countDocuments({
        paymentStatus: 'paid',
        fulfillmentStatus: { $in: ['order_received', 'in_kitchen', 'sent_to_delivery'] },
      }),
      OrderModel.countDocuments({
        paymentStatus: 'pending',
        fulfillmentStatus: 'awaiting_payment',
      }),
      OrderModel.countDocuments({
        paymentStatus: 'paid',
        fulfillmentStatus: { $ne: 'cancelled' },
      }),
      OrderModel.aggregate([
        {
          $match: {
            paymentStatus: 'paid',
            fulfillmentStatus: { $ne: 'cancelled' },
          },
        },
        { $group: { _id: null, total: { $sum: '$totalAmount' } } },
      ]),
      PaymentModel.aggregate([
        {
          $match: {
            verificationStatus: 'refunded',
            refundStatus: 'processed',
          },
        },
        { $group: { _id: null, total: { $sum: '$refundAmount' } } },
      ]),
      PaymentModel.aggregate([
        {
          $match: {
            verificationStatus: 'verified',
            reconciliationStatus: 'late_payment_refund_required',
          },
        },
        { $group: { _id: null, total: { $sum: '$amount' } } },
      ]),
      PaymentModel.aggregate([
        { $match: { 'secondaryCapturedPaymentIds.0': { $exists: true } } },
        { $unwind: '$secondaryCapturedPaymentIds' },
        { $match: { 'secondaryCapturedPaymentIds.refundStatus': { $ne: 'processed' } } },
        { $group: { _id: null, total: { $sum: '$secondaryCapturedPaymentIds.amount' } } },
      ]),
      ReservationModel.countDocuments({ status: 'active' }),
      ReservationModel.countDocuments({ status: 'active', expiresAt: { $lte: now } }),
      OrderModel.distinct('_id', {
        reconciliationStatus: { $in: ALERT_RECONCILIATION_STATUSES },
      }),
      PaymentModel.distinct('order', {
        reconciliationStatus: { $in: ALERT_RECONCILIATION_STATUSES },
      }),
    ]);

    const alertOrderIdSet = new Set([
      ...alertOrderIds.map((id) => String(id)),
      ...alertPaymentOrderIds.map((id) => String(id)),
    ]);

    const verifiedRevenuePaise =
      verifiedRevenueAgg && verifiedRevenueAgg[0] ? verifiedRevenueAgg[0].total : 0;
    const processedRefundsPaise =
      processedRefundsAgg && processedRefundsAgg[0] ? processedRefundsAgg[0].total : 0;
    const unresolvedLatePaymentPaise =
      unresolvedLateAgg && unresolvedLateAgg[0] ? unresolvedLateAgg[0].total : 0;
    const unresolvedDuplicateCapturePaise =
      unresolvedDupAgg && unresolvedDupAgg[0] ? unresolvedDupAgg[0].total : 0;

    return {
      activeOrdersCount,
      awaitingPaymentCount,
      paidOrdersCount,
      verifiedRevenuePaise,
      grossCapturedSalesPaise: verifiedRevenuePaise,
      processedRefundsPaise,
      unresolvedLatePaymentPaise,
      unresolvedDuplicateCapturePaise,
      activeReservationsCount,
      expiredActiveReservationsCount,
      reconciliationAlertsCount: alertOrderIdSet.size,
      currency: 'INR',
    };
  }

  async function listAdminOrders({
    paymentStatus,
    fulfillmentStatus,
    search,
    startDate,
    endDate,
    page = 1,
    limit = 15,
  }) {
    const filter = {};
    if (paymentStatus) filter.paymentStatus = paymentStatus;
    if (fulfillmentStatus) filter.fulfillmentStatus = fulfillmentStatus;

    if (search && search.trim()) {
      const safeRegex = new RegExp(escapeRegexLiteral(search.trim()), 'i');
      filter.$or = [
        { orderNumber: safeRegex },
        { 'deliveryAddress.recipientName': safeRegex },
      ];
    }

    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) filter.createdAt.$gte = new Date(startDate);
      if (endDate) filter.createdAt.$lte = new Date(endDate);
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

  async function getAdminOrderDetail(orderId, { now = new Date() } = {}) {
    const order = await OrderModel.findById(orderId).lean();
    if (!order) {
      throw new AppError(404, 'Order not found.', { code: 'ORDER_NOT_FOUND' });
    }

    const [payments, reservation, stockMovements] = await Promise.all([
      PaymentModel.find({ order: order._id }).sort({ createdAt: -1 }).lean(),
      ReservationModel.findOne({ order: order._id }).lean(),
      StockMovementModel.find({ order: order._id }).sort({ createdAt: 1, _id: 1 }).lean(),
    ]);

    const ingIdSet = new Set();
    if (reservation && Array.isArray(reservation.items)) {
      for (const item of reservation.items) {
        if (item.ingredient) ingIdSet.add(String(item.ingredient));
      }
    }
    for (const move of stockMovements) {
      if (move.ingredient) ingIdSet.add(String(move.ingredient));
    }

    const ingredientNameById = new Map();
    if (ingIdSet.size > 0 && IngredientModel) {
      const ings = await IngredientModel.find({ _id: { $in: Array.from(ingIdSet) } })
        .select('_id name')
        .lean();
      for (const ing of ings) {
        ingredientNameById.set(String(ing._id), ing.name);
      }
    }

    const orderNumberById = new Map([[String(order._id), order.orderNumber || null]]);

    return {
      order: serializeOrder(order),
      payments: payments.map((p) => serializeAdminPayment(p, orderNumberById)),
      reservation: serializeReservationSummary(reservation, {
        ingredientNameById,
        orderNumberById,
        now,
      }),
      stockMovements: stockMovements.map((m) =>
        serializeOrderStockMovement(m, ingredientNameById)
      ),
    };
  }

  async function listAdminPayments({
    verificationStatus,
    reconciliationStatus,
    gateway,
    page = 1,
    limit = 15,
  }) {
    const filter = {};
    if (verificationStatus) filter.verificationStatus = verificationStatus;
    if (reconciliationStatus) filter.reconciliationStatus = reconciliationStatus;
    if (gateway) filter.gateway = gateway;

    const skip = (page - 1) * limit;
    const [total, docs] = await Promise.all([
      PaymentModel.countDocuments(filter),
      PaymentModel.find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const orderIds = Array.from(
      new Set(docs.map((p) => (p.order ? String(p.order) : null)).filter(Boolean))
    );
    const orderNumberById = new Map();
    if (orderIds.length > 0) {
      const orders = await OrderModel.find({ _id: { $in: orderIds } })
        .select('_id orderNumber')
        .lean();
      for (const o of orders) {
        orderNumberById.set(String(o._id), o.orderNumber || null);
      }
    }

    return {
      items: docs.map((p) => serializeAdminPayment(p, orderNumberById)),
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async function listAdminReservations({
    status,
    expiredOnly = false,
    page = 1,
    limit = 15,
    now = new Date(),
  }) {
    const filter = {};
    if (expiredOnly) {
      filter.status = 'active';
      filter.expiresAt = { $lte: now };
    } else if (status) {
      filter.status = status;
    }

    const skip = (page - 1) * limit;
    const [total, docs, activeCount, expiredActiveCount] = await Promise.all([
      ReservationModel.countDocuments(filter),
      ReservationModel.find(filter)
        .sort({ expiresAt: 1, createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      ReservationModel.countDocuments({ status: 'active' }),
      ReservationModel.countDocuments({ status: 'active', expiresAt: { $lte: now } }),
    ]);

    const orderIds = Array.from(
      new Set(docs.map((r) => (r.order ? String(r.order) : null)).filter(Boolean))
    );
    const ingIds = new Set();
    for (const r of docs) {
      for (const item of r.items || []) {
        if (item.ingredient) ingIds.add(String(item.ingredient));
      }
    }

    const [orders, ings] = await Promise.all([
      orderIds.length > 0
        ? OrderModel.find({ _id: { $in: orderIds } }).select('_id orderNumber').lean()
        : [],
      ingIds.size > 0 && IngredientModel
        ? IngredientModel.find({ _id: { $in: Array.from(ingIds) } }).select('_id name').lean()
        : [],
    ]);

    const orderNumberById = new Map(orders.map((o) => [String(o._id), o.orderNumber || null]));
    const ingredientNameById = new Map(ings.map((i) => [String(i._id), i.name]));

    return {
      items: docs.map((r) =>
        serializeReservationSummary(r, { ingredientNameById, orderNumberById, now })
      ),
      pagination: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
      summary: {
        activeCount,
        expiredActiveCount,
      },
    };
  }

  return {
    getCommerceOverview,
    listAdminOrders,
    getAdminOrderDetail,
    listAdminPayments,
    listAdminReservations,
  };
}

module.exports = {
  ALERT_RECONCILIATION_STATUSES,
  escapeRegexLiteral,
  createAdminCommerceService,
};
