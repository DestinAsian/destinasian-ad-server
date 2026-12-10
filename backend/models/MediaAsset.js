const mongoose = require('mongoose');

const mediaAssetSchema = new mongoose.Schema({
  account: { type: mongoose.Schema.Types.ObjectId, ref: 'Account', required: true },
  name: { type: String, required: true },
  digest: { type: String, required: true, select: false },
  usageRevision: { type: Number, select: false },
  mimeType: String,
  data: { type: Buffer, select: false },
  externalUrl: String
}, { timestamps: true });

mediaAssetSchema.index({ account: 1, digest: 1 }, { unique: true });
mediaAssetSchema.index({ account: 1, createdAt: -1, _id: -1 });

module.exports = mongoose.model('MediaAsset', mediaAssetSchema);
