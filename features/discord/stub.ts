import { EventEmitter } from "node:events";

export const viewChannel = 1024n;
export const readMessageHistory = 65536n;
export const messageContentIntent = 32768;

export type ChannelStub = {
  id: string;
  guild: { id: string; members: { me: object | null } } | undefined;
  isTextBased: () => boolean;
  isDMBased: () => boolean;
  permissionsFor: () => { bitfield: bigint } | null;
};

export function channelStub(options: {
  id: string;
  guildId?: string;
  text?: boolean;
  dm?: boolean;
  me?: boolean;
  permissions?: bigint | null;
}): ChannelStub {
  const {
    id,
    guildId = "1",
    text = true,
    dm = false,
    me = true,
    permissions = viewChannel,
  } = options;
  return {
    id,
    guild: dm ? undefined : { id: guildId, members: { me: me ? {} : null } },
    isTextBased: () => text,
    isDMBased: () => dm,
    permissionsFor: () => (permissions === null ? null : { bitfield: permissions }),
  };
}

export function gatewayStub(channels: ChannelStub[], intent = true) {
  let contentIntent = intent;
  const client = Object.assign(new EventEmitter(), {
    ws: new EventEmitter(),
    channels: { cache: new Map(channels.map((ch) => [ch.id, ch])) },
    options: {
      intents: {
        has: (bit: number) => bit === messageContentIntent && contentIntent,
      },
    },
  });
  return {
    client,
    setIntent: (enabled: boolean) => {
      contentIntent = enabled;
    },
  };
}
