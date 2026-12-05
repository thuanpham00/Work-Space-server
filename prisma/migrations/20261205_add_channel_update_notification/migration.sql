-- Add CHANNEL_PRIVACY_UPDATED / CHANNEL_INFO_UPDATED to notification_type enum
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'channel_privacy_updated';
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'channel_info_updated';
