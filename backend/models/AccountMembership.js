const mongoose = require('mongoose');

const accountMembershipSchema = new mongoose.Schema({
  accountId: { type: mongoose.Schema.Types.ObjectId, ref: 'Account', required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  role: { type: String, enum: ['owner', 'administrator', 'editor'], required: true },
  status: { type: String, enum: ['pending', 'active', 'revoked'], required: true },
  grantedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  revokedAt: Date
}, { timestamps: true });

accountMembershipSchema.index({ accountId: 1, userId: 1 }, { unique: true });
accountMembershipSchema.index({ userId: 1, status: 1, accountId: 1 });
accountMembershipSchema.index({ accountId: 1, status: 1, role: 1 });

module.exports = mongoose.model('AccountMembership', accountMembershipSchema);
