import express from 'express';

const app = express();

const PORT = process.env.PORT;






app.get('/', (req, res) => {
    res.send('<h3>Welcome to the Resilient Plugin API</h3>');
});




app.listen(PORT, () => {
    console.log(`Server is running on port ${PORT}`);
});