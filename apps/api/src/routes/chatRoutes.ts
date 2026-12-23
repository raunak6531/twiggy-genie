import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  createConversation,
  deleteConversation,
  getConversationWithMessages,
  listConversations,
} from '../agent/conversationStore.js';
import { type GenieStreamEvent, runGenieTurn } from '../agent/genieAgent.js';
import { requireAuth } from '../middleware/auth.js';

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1).max(2000),
  conversation_id: z.string().uuid().optional(),
  stream: z.boolean().optional(),
});

const CreateConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
});

const ConversationIdParamSchema = z.object({
  id: z.string().uuid(),
});

function writeSseEvent(res: Response, event: GenieStreamEvent): void {
  res.write(`event: ${event.type}\n`);
  res.write(`data: ${JSON.stringify(event.data)}\n\n`);
}

export function createChatRouter(): Router {
  const router = Router();

  router.use(['/chat', '/conversations'], requireAuth);

  router.post('/chat', async (req, res, next) => {
    try {
      const input = ChatRequestSchema.parse(req.body);
      const wantsStream =
        input.stream !== false &&
        (input.stream === true || (req.headers.accept ?? '').includes('text/event-stream'));

      if (wantsStream) {
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();

        try {
          await runGenieTurn({
            userId: req.user!.id,
            bearerToken: req.authToken!,
            message: input.message,
            conversationId: input.conversation_id,
            onEvent: (event) => writeSseEvent(res, event),
          });
        } catch (err) {
          writeSseEvent(res, {
            type: 'error',
            data: {
              code: 'INTERNAL_ERROR',
              message: err instanceof Error ? err.message : 'Streaming chat failed.',
            },
          });
        } finally {
          res.end();
        }
        return;
      }

      const result = await runGenieTurn({
        userId: req.user!.id,
        bearerToken: req.authToken!,
        message: input.message,
        conversationId: input.conversation_id,
      });
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations', async (req, res, next) => {
    try {
      const conversations = await listConversations(req.user!.id);
      res.status(200).json({ conversations });
    } catch (err) {
      next(err);
    }
  });

  router.post('/conversations', async (req, res, next) => {
    try {
      const body = CreateConversationSchema.parse(req.body ?? {});
      const conversation = await createConversation(req.user!.id, body.title);
      res.status(201).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  router.get('/conversations/:id', async (req, res, next) => {
    try {
      const { id } = ConversationIdParamSchema.parse(req.params);
      const data = await getConversationWithMessages(req.user!.id, id);
      res.status(200).json(data);
    } catch (err) {
      next(err);
    }
  });

  router.delete('/conversations/:id', async (req, res, next) => {
    try {
      const { id } = ConversationIdParamSchema.parse(req.params);
      await deleteConversation(req.user!.id, id);
      res.status(200).json({ deleted: true, id });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
