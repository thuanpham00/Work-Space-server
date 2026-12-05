-- Add CHANNEL_ROLE_GRANTED / CHANNEL_ROLE_REVOKED to notification_type enum
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'channel_role_granted';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'channel_role_revoked';
