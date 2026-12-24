const { z } = require('zod');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const strongPasswordSchema = z
  .string({ message: 'Password must be a string.' })
  .min(8, 'Password must be at least 8 characters long.')
  .max(128, 'Password cannot exceed 128 characters.')
  .refine((val) => /[A-Z]/.test(val), 'Password must include at least one uppercase letter.')
  .refine((val) => /[a-z]/.test(val), 'Password must include at least one lowercase letter.')
  .refine((val) => /[0-9]/.test(val), 'Password must include at least one digit.')
  .refine(
    (val) => /[^A-Za-z0-9]/.test(val),
    'Password must include at least one special character.'
  );

const normalizedEmailSchema = z
  .string({ message: 'Email must be a string.' })
  .trim()
  .toLowerCase()
  .max(254, 'Email address cannot exceed 254 characters.')
  .regex(EMAIL_REGEX, 'Please provide a valid email address.');

const existingPasswordSchema = z
  .string({ message: 'Password must be a string.' })
  .min(1, 'Password is required.')
  .max(128, 'Password cannot exceed 128 characters.');

const rawTokenSchema = z
  .string({ message: 'Token must be a string.' })
  .trim()
  .min(16, 'Invalid token.')
  .max(256, 'Invalid token.');

const registerSchema = z
  .object({
    fullName: z
      .string({ message: 'Full name must be a string.' })
      .trim()
      .min(2, 'Full name must be at least 2 characters.')
      .max(100, 'Full name cannot exceed 100 characters.'),
    email: normalizedEmailSchema,
    password: strongPasswordSchema,
  })
  .strict();

const loginSchema = z
  .object({
    email: normalizedEmailSchema,
    password: existingPasswordSchema,
  })
  .strict();

const verifyEmailSchema = z
  .object({
    token: rawTokenSchema,
    password: existingPasswordSchema,
  })
  .strict();

const resendVerificationSchema = z
  .object({
    email: normalizedEmailSchema,
    password: existingPasswordSchema,
  })
  .strict();

const forgotPasswordSchema = z
  .object({
    email: normalizedEmailSchema,
  })
  .strict();

const resetPasswordSchema = z
  .object({
    token: rawTokenSchema,
    newPassword: strongPasswordSchema,
  })
  .strict();

module.exports = {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  resetPasswordSchema,
};
