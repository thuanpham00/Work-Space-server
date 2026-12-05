-- Add WORKSPACE_POLICY_UPDATED to notification_type enum
ALTER TYPE "notification_type" ADD VALUE IF NOT EXISTS 'workspace_policy_updated';
