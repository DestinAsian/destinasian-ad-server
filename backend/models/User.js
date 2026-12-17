const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const {
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH
} = require('../utils/passwordPolicy');

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\w+([\.-]?\w+)*@\w+([\.-]?\w+)*(\.\w{2,3})+$/, 'Please provide a valid email']
    },
    password: {
      type: String,
      required: true,
      minlength: MIN_PASSWORD_LENGTH,
      maxlength: MAX_PASSWORD_LENGTH,
      select: false
    },
    name: {
      type: String,
      required: true,
      trim: true
    },
    role: {
      type: String,
      enum: ['owner', 'editor'],
      default: 'editor'
    },
    systemRole: {
      type: String,
      enum: ['platform_admin', null]
    },
    isActive: {
      type: Boolean,
      default: true
    },
    tokenVersion: {
      type: Number,
      default: 0
    },
    twoFactorEnabled: {
      type: Boolean,
      default: false
    },
    twoFactorSecret: {
      type: String,
      select: false
    },
    twoFactorTempSecret: {
      type: String,
      select: false
    },
    twoFactorConfirmedAt: {
      type: Date
    },
    twoFactorLastUsedStep: {
      type: Number,
      select: false
    },
    twoFactorLastVerifiedAt: {
      type: Date
    },
    accounts: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Account'
      }
    ],
    resetPasswordToken: {
      type: String,
      select: false
    },
    resetPasswordExpire: {
      type: Date
    }
  },
  { timestamps: true }
);

userSchema.index(
  { role: 1 },
  {
    unique: true,
    partialFilterExpression: { role: 'owner' }
  }
);

// Hash password before saving
userSchema.pre('save', async function() {
  if (!this.isModified('password')) {
    return;
  }

  const salt = await bcrypt.genSalt(10);
  this.password = await bcrypt.hash(this.password, salt);
});

// Method to compare passwords
userSchema.methods.matchPassword = async function(enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

module.exports = mongoose.model('User', userSchema);
