(function () {
    const API_BASE = '';

    function getAuthHeaders() {
        var token = window.Auth ? window.Auth.getAuthToken() : null;
        return token ? { 'Authorization': 'Bearer ' + token } : {};
    }

    async function requestBody(path, options) {
        var authHeaders = getAuthHeaders();
        var mergedOptions = { ...options, headers: { ...authHeaders, ...(options && options.headers || {}) } };
        const response = await fetch(API_BASE + path, mergedOptions);
        let body = null;
        try {
            body = await response.json();
        } catch (error) {
            body = { success: false, message: '接口返回格式错误' };
        }

        if (!response.ok || !body.success) {
            if (response.status === 401 && window.Auth && window.Auth.isLoggedIn && window.Auth.isLoggedIn()) {
                window.Auth.expireSession();
            }
            const message = body && body.message ? body.message : '请求失败';
            throw new Error(message);
        }

        return body;
    }

    async function request(path, options) {
        const body = await requestBody(path, options);
        return body.data;
    }

    async function getAllPages(path, params) {
        const query = new URLSearchParams();
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== '') query.set(key, value);
        });
        query.set('limit', '100');

        const items = [];
        let offset = 0;
        while (true) {
            query.set('offset', String(offset));
            const separator = path.includes('?') ? '&' : '?';
            const body = await requestBody(path + separator + query.toString());
            const page = Array.isArray(body.data) ? body.data : [];
            items.push(...page);
            if (!body.pagination || !body.pagination.hasMore || page.length === 0) break;
            offset += page.length;
        }
        return items;
    }

    function buildQuery(params) {
        const query = new URLSearchParams();
        Object.entries(params || {}).forEach(([key, value]) => {
            if (value !== undefined && value !== null && value !== '') {
                query.set(key, value);
            }
        });
        const text = query.toString();
        return text ? '?' + text : '';
    }

    window.CatApi = {
        getCats(params) {
            if (params && (params.limit !== undefined || params.offset !== undefined)) {
                return request('/api/cats' + buildQuery(params));
            }
            return getAllPages('/api/cats', params);
        },
        getCat(id) {
            return request('/api/cats/' + encodeURIComponent(id));
        },
        createCat(data) {
            return request('/api/cats', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(data)
            });
        },
        updateCat(id, data) {
            return request('/api/cats/' + encodeURIComponent(id), {
                method: 'PUT',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(data)
            });
        },
        deleteCat(id) {
            return request('/api/cats/' + encodeURIComponent(id), {
                method: 'DELETE'
            });
        },
        updateStats(id, stats) {
            return request('/api/cats/' + encodeURIComponent(id) + '/stats', {
                method: 'PATCH',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify(stats)
            });
        },
        async uploadImage(file) {
            const formData = new FormData();
            formData.append('image', file);
            return request('/api/upload', {
                method: 'POST',
                body: formData
            });
        },
        shareCat(id) {
            return request('/api/cats/' + encodeURIComponent(id) + '/share', { method: 'PATCH' });
        },
        getComments(catId) {
            return request('/api/cats/' + encodeURIComponent(catId) + '/comments');
        },
        createComment(catId, content) {
            return request('/api/cats/' + encodeURIComponent(catId) + '/comments', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ content: content })
            });
        },
        deleteComment(commentId) {
            return request('/api/comments/' + encodeURIComponent(commentId), { method: 'DELETE' });
        },
        getMyCats(params) {
            if (params && (params.limit !== undefined || params.offset !== undefined)) {
                return request('/api/users/me/cats' + buildQuery(params));
            }
            return getAllPages('/api/users/me/cats', params);
        }
    };
})();
