import { Server } from "@tus/server";

import { base } from "#lib/utils/base.ts";
import { finalizeUpload, StagingStore } from "./stagingStore";
import { authenticateTicket, TransferError } from "./tickets";

export const TUS_PATH = `${base}/api/v2/transfer/files`;

let server: Server | undefined;

/** The tus server of the upload endpoint. Every request is authenticated by its ticket alone. */
export function tusServer(): Server {
	server ??= new Server({
		path: TUS_PATH,
		datastore: new StagingStore(),
		relativeLocation: true,
		// A ticket makes one upload and its public id is the upload's id.
		namingFunction: async (req) =>
			(await authenticateTicket(req.headers, "upload"))._id.toHexString(),
		maxSize: async (req) => (await authenticateTicket(req.headers, "upload")).maxSize,
		onIncomingRequest: async (req, uploadId) => {
			const ticket = await authenticateTicket(req.headers, "upload");
			if (ticket._id.toHexString() !== uploadId)
				throw new TransferError(403, "Not this ticket's upload");
		},
		onUploadFinish: async (_req, upload) => {
			await finalizeUpload(upload.id);
			return {};
		},
		onResponseError: (_req, err) => {
			if (err instanceof TransferError)
				return { status_code: err.status, body: `${err.message}\n` };
			return undefined;
		},
	});
	return server;
}
