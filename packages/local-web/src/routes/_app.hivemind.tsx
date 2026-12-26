import { createFileRoute } from '@tanstack/react-router';
import { HiveMind } from '@/pages/hivemind/HiveMind';
export const Route = createFileRoute('/_app/hivemind')({ component: HiveMind });
