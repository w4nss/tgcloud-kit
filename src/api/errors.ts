export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export function validationError(message: string, details?: Record<string, unknown>): AppError {
  return new AppError(400, 'VALIDATION_ERROR', message, details);
}

export function unauthorized(message = 'Unauthorized'): AppError {
  return new AppError(401, 'UNAUTHORIZED', message);
}

export function forbidden(message = 'Forbidden', code = 'FORBIDDEN'): AppError {
  return new AppError(403, code, message);
}

export function notFound(message = 'Not found'): AppError {
  return new AppError(404, 'NOT_FOUND', message);
}

export function conflict(message: string, code = 'CONFLICT'): AppError {
  return new AppError(409, code, message);
}

export function projectNotActive(status: string): AppError {
  return new AppError(409, 'PROJECT_NOT_ACTIVE', `Project is not active (status: ${status})`);
}

export function quotaExceeded(usedCount: number, monthlyLimit: number): AppError {
  return new AppError(429, 'QUOTA_EXCEEDED', 'Monthly delivery quota exceeded', {
    usedCount,
    monthlyLimit,
  });
}
