const mongoose = require('mongoose');

const tokenSchema = new mongoose.Schema({
  label: { type: String, required: true },
  digest: { type: String, required: true, unique: true, select: false },
  account: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  owner: { type: mongoose.Schema.Types.ObjectId, required: true },
  kind: { type: String, enum: ['legacy', 'account'] },
  approvedBy: { type: mongoose.Schema.Types.ObjectId },
  approvedAt: Date,
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null }
}, { timestamps: true });

module.exports = mongoose.model('ReportToken', tokenSchema);
