import { JobStopped } from "../staff/Jobs.js";
import { LLMResponse } from "./LLMResponse.js";
import { LLMResponseStatus } from "./LLMResponseStatus.js";

export class LLMResponseFuture {
    status: LLMResponseStatus;
    promise?: Promise<void>;
    result?: any;
    error?: Error;

    constructor(promise: Promise<LLMResponse>) {
        this.status = LLMResponseStatus.InProgress;
        // Observe failures immediately. The future may only be polled, or read after cancellation.
        // getResponse() raises the stored error for every caller, including callers already waiting.
        this.promise = promise.then(response => {
            this.status = LLMResponseStatus.Success;
            this.result = response;
            this.promise = undefined;
        }, (error: unknown) => {
            this.status = error instanceof JobStopped ? LLMResponseStatus.Cancelled : LLMResponseStatus.Error;
            this.error = error instanceof Error ? error : new Error("Extraction failed", { cause: error });
            this.promise = undefined;
        });
    }

    public async getResponse(): Promise<LLMResponse> {
        if (this.promise) {
            await this.promise;
        }

        switch (this.status) {
            case LLMResponseStatus.InProgress:
                throw new Error("Response is still in progress");
            case LLMResponseStatus.Success:
                return this.result;
            case LLMResponseStatus.Error:
                throw this.error || new Error("An error occurred while processing the response");
            case LLMResponseStatus.Cancelled:
                throw this.error ?? new JobStopped();
            default:
                throw new Error("Unknown response status");
        }
    }

    public getResponseNow(): LLMResponse | null {
        if (this.status === LLMResponseStatus.Success) {
            return this.result || null;
        }
        return null;
    }

    public getStatus(): LLMResponseStatus {
        return this.status;
    }

    public getError(): Error | undefined {
        return this.error;
    }
}
