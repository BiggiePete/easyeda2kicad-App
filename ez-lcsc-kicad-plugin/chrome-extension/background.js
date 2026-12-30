const CONNECTOR_URL = 'http://localhost:3030';

function parseResponse(response) {
	return response
		.json()
		.catch(() => null)
		.then((data) => {
			if (!response.ok) {
				const message =
					(data && (data.error || data.message)) || `Desktop connector returned ${response.status}`;
				throw new Error(message);
			}
			if (data && data.error) {
				throw new Error(String(data.error));
			}
			return data;
		});
}

function forwardError(error, sendResponse) {
	console.error('Error:', error);
	sendResponse({ error: error instanceof Error ? error.message : String(error) });
}

chrome.runtime.onInstalled.addListener(() => {
	console.log('Extension Installed');

	// Set up any initial tasks when the extension is installed
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
	switch (message.action) {
		case 'getHealth':
			fetch(`${CONNECTOR_URL}/api/getHealth`, {
				method: 'GET',
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => sendResponse(data))
				.catch((error) => {
					console.error('Error:', error);
					sendResponse(null);
				});
			return true;
		case 'getProjectList':
			fetch(`${CONNECTOR_URL}/api/getProjectList`, {
				method: 'GET',
				headers: {
					'Content-Type': 'application/json'
				},
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					sendResponse(data && data.message !== undefined ? data.message : null);
				})
				.catch((error) => {
					console.error('Error:', error);
					sendResponse(null);
				});
			return true;
		case 'getActiveProjects':
			fetch(`${CONNECTOR_URL}/api/getActiveProjects`, {
				method: 'GET',
				headers: {
					'Content-Type': 'application/json'
				},
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					sendResponse(Array.isArray(data && data.message) ? data.message : []);
				})
				.catch((error) => forwardError(error, sendResponse));
			return true;
		case 'getActiveProject':
			fetch(`${CONNECTOR_URL}/api/getActiveProject`, {
				method: 'GET',
				headers: {
					'Content-Type': 'application/json'
				},
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					sendResponse(data && data.message ? data.message : null);
				})
				.catch((error) => {
					// Older connector builds don't have this endpoint yet; the panel still works.
					console.warn('Could not read active KiCad project:', error);
					sendResponse(null);
				});
			return true;
		case 'add2Project':
			fetch(`${CONNECTOR_URL}/api/addTOProject`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(message.data),
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					if (data && data.success === false) {
						sendResponse({
							error: data.message || 'The desktop connector could not import that part.'
						});
						return;
					}
					sendResponse(data);
				})
				.catch((error) => forwardError(error, sendResponse));
			return true;
		case 'createNewProject':
			fetch(`${CONNECTOR_URL}/api/createNewProject`, {
				method: 'GET',
				headers: {
					'Content-Type': 'application/json'
				},
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					sendResponse(data);
				})
				.catch((error) => forwardError(error, sendResponse));
			return true;
		case 'removeProject':
			fetch(`${CONNECTOR_URL}/api/removeProject`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json'
				},
				body: JSON.stringify(message.data),
				mode: 'cors'
			})
				.then(parseResponse)
				.then((data) => {
					sendResponse(data);
				})
				.catch((error) => forwardError(error, sendResponse));
			return true;
		case 'openPOPUP':
			chrome.action.openPopup();
			break;
		default:
			break;
	}
});
