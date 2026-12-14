const mongoose = require('mongoose');

const snapshotSchema = new mongoose.Schema({
  _id: String,
  account: { type: mongoose.Schema.Types.ObjectId, required: true },
  date: { type: String, required: true },
  rows: { type: [mongoose.Schema.Types.Mixed], required: true },
  rowCount: { type: Number, required: true },
  layoutVersion: Number,
  generatedAt: { type: Date, required: true }
}, { versionKey: false });

module.exports = mongoose.model('ReportSnapshot', snapshotSchema);
