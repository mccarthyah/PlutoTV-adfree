const sleep = ms =>
  new Promise(resolve => setTimeout(resolve, ms));

export async function requestJSON(url, options = {}) {
  const attempts = options.attempts || 3;
  const timeout = options.timeout || 15000;

  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      timeout
    );

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          ...options.headers,
        },
      });

      if (!response.ok) {
        const error = new Error(
          'HTTP ' + response.status
        );

        error.status = response.status;
        throw error;
      }

      const data = await response.json();

      console.log(
        'NETWORK SUCCESS',
        'attempt=' + attempt
      );

      return data;

    } catch (error) {
      lastError = error;

      console.log(
        'NETWORK ERROR',
        'attempt=' + attempt,
        String(error)
      );

      if (
        error.status >= 400 &&
        error.status < 500 &&
        ![408, 429].includes(error.status)
      ) {
        throw error;
      }

      if (attempt < attempts) {
        await sleep(attempt * 1000);
      }

    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError;
}
