import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CloseChatDto, MAX_CLOSING_SUMMARY_LENGTH } from './close-chat.dto';
import { MAX_MESSAGE_LENGTH, SendMessageDto } from './send-message.dto';
import { HistoryQueryDto } from './history-query.dto';

async function check<T extends object>(cls: new () => T, plain: object) {
  const dto = plainToInstance(cls, plain);
  return { dto, errors: await validate(dto) };
}

describe('socket DTOs', () => {
  describe('SendMessageDto', () => {
    it('trims content', async () => {
      const { dto, errors } = await check(SendMessageDto, {
        content: '  hi  ',
        clientMessageId: 'c-1',
      });
      expect(errors).toHaveLength(0);
      expect(dto.content).toBe('hi');
    });

    it.each(['', '   ', undefined, 42])('rejects %p', async (content) => {
      const { errors } = await check(SendMessageDto, {
        content,
        clientMessageId: 'c-1',
      });
      expect(errors).not.toHaveLength(0);
    });

    it('accepts exactly the maximum length and rejects one more', async () => {
      const ok = await check(SendMessageDto, {
        content: 'a'.repeat(MAX_MESSAGE_LENGTH),
        clientMessageId: 'c-1',
      });
      const tooLong = await check(SendMessageDto, {
        content: 'a'.repeat(MAX_MESSAGE_LENGTH + 1),
        clientMessageId: 'c-1',
      });
      expect(ok.errors).toHaveLength(0);
      expect(tooLong.errors).not.toHaveLength(0);
    });
  });

  describe('SendMessageDto.clientMessageId', () => {
    it.each([undefined, '', 'has space', 'x'.repeat(65)])(
      'rejects %p',
      async (clientMessageId) => {
        const { errors } = await check(SendMessageDto, {
          content: 'hi',
          clientMessageId,
        });
        expect(errors.map((e) => e.property)).toEqual(['clientMessageId']);
      },
    );

    it('accepts a UUID', async () => {
      const { errors } = await check(SendMessageDto, {
        content: 'hi',
        clientMessageId: '0f8fad5b-d9cb-469f-a165-70867728950e',
      });
      expect(errors).toHaveLength(0);
    });
  });

  describe('HistoryQueryDto', () => {
    it.each([{ limit: 0 }, { limit: 51 }, { before: 'not-a-uuid' }])(
      'rejects %p',
      async (query) => {
        const { errors } = await check(HistoryQueryDto, query);
        expect(errors).not.toHaveLength(0);
      },
    );

    it('converts a query-string limit to a number', async () => {
      const { dto, errors } = await check(HistoryQueryDto, { limit: '20' });
      expect(errors).toHaveLength(0);
      expect(dto.limit).toBe(20);
    });
  });

  describe('CloseChatDto', () => {
    it('rejects an empty summary', async () => {
      const { errors } = await check(CloseChatDto, { closingSummary: '  ' });
      expect(errors).not.toHaveLength(0);
    });

    it('caps the summary at 1,000 characters', async () => {
      const ok = await check(CloseChatDto, {
        closingSummary: 'a'.repeat(MAX_CLOSING_SUMMARY_LENGTH),
      });
      const tooLong = await check(CloseChatDto, {
        closingSummary: 'a'.repeat(MAX_CLOSING_SUMMARY_LENGTH + 1),
      });
      expect(ok.errors).toHaveLength(0);
      expect(tooLong.errors).not.toHaveLength(0);
    });
  });
});
