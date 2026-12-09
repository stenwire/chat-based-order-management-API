import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CloseChatDto, MAX_CLOSING_SUMMARY_LENGTH } from './close-chat.dto';
import { MAX_MESSAGE_LENGTH, SendMessageDto } from './send-message.dto';

async function check<T extends object>(cls: new () => T, plain: object) {
  const dto = plainToInstance(cls, plain);
  return { dto, errors: await validate(dto) };
}

describe('socket DTOs', () => {
  describe('SendMessageDto', () => {
    it('trims content', async () => {
      const { dto, errors } = await check(SendMessageDto, {
        content: '  hi  ',
      });
      expect(errors).toHaveLength(0);
      expect(dto.content).toBe('hi');
    });

    it.each(['', '   ', undefined, 42])('rejects %p', async (content) => {
      const { errors } = await check(SendMessageDto, { content });
      expect(errors).not.toHaveLength(0);
    });

    it('accepts exactly the maximum length and rejects one more', async () => {
      const ok = await check(SendMessageDto, {
        content: 'a'.repeat(MAX_MESSAGE_LENGTH),
      });
      const tooLong = await check(SendMessageDto, {
        content: 'a'.repeat(MAX_MESSAGE_LENGTH + 1),
      });
      expect(ok.errors).toHaveLength(0);
      expect(tooLong.errors).not.toHaveLength(0);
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
