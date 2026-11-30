# Команди для виконання ЛР №5 (Варіант 3)

Усі команди — для bash (Linux/macOS/WSL/Git Bash). Блоки виконуйте по черзі в одному терміналі.

## 0. Перевірка середовища

```bash
node --version                      # потрібно 22.13+
aws sts get-caller-identity         # профіль AWS CLI працює (запишіть Account для скріншота)
aws configure list                  # регіон має бути eu-central-1
export AWS_DEFAULT_REGION=eu-central-1
# якщо використовуєте іменований профіль:  export AWS_PROFILE=serverless
```

## 1. Створення проєкту

Якщо ви отримали готовий архів — розпакуйте його й перейдіть до кроку «Встановлення залежностей».
Якщо створюєте з нуля (як у методичці):

```bash
mkdir lab5-api && cd lab5-api
git init
npm init -y
npm pkg set type=module
# далі скопіюйте файли: serverless.yml, package.json (залежності), src/, test/, README.md
```

Встановлення залежностей і osls:

```bash
npm install                         # @aws-sdk/client-dynamodb, @aws-sdk/lib-dynamodb
npm install -g osls@4
osls --version                      # скріншот
npm test                            # модульні тести; очікується 44 passed, 0 failed
```

## 2. Токен і розгортання

```bash
export API_TOKEN="$(openssl rand -hex 16)"
echo "$API_TOKEN"                   # збережіть: потрібен для запитів і тестів

osls deploy                         # скріншот результату (endpoints + functions)
osls info
```

Адреса API (надійніше, ніж `grep` по виводу osls):

```bash
API=$(aws cloudformation describe-stacks --stack-name lab5-api-dev \
  --query "Stacks[0].Outputs[?OutputKey=='HttpApiUrl'].OutputValue" --output text)
echo "$API"
AUTH="Authorization: Bearer $API_TOKEN"
```

## 3. Перевірка кодів відповіді (таблиця 4.6)

```bash
# --- 401: заголовка немає (шлюз відхиляє, не викликаючи жодної Lambda)
curl -i -s -X POST "$API/organizations" -H "content-type: application/json" -d '{}'

# --- 400: тіло не є коректним JSON
curl -i -s -X POST "$API/organizations" -H "$AUTH" -H "content-type: application/json" -d '{oops'

# --- 422: JSON коректний, поля не проходять перевірку
curl -i -s -X POST "$API/organizations" -H "$AUTH" -H "content-type: application/json" -d '{}'

# --- 201: організацію створено
curl -i -s -X POST "$API/organizations" -H "$AUTH" -H "content-type: application/json" \
  -d '{"orgId":"42","name":"Кафедра МПУ","description":"тест"}'

# --- 409: повторний запит (orgId вже існує)
curl -i -s -X POST "$API/organizations" -H "$AUTH" -H "content-type: application/json" \
  -d '{"orgId":"42","name":"Кафедра МПУ","description":"тест"}'

# --- 200: читання організації (поки без користувачів)
curl -i -s "$API/organizations/42" -H "$AUTH"

# --- 404: організації немає
curl -i -s "$API/organizations/nope" -H "$AUTH"
curl -i -s -X POST "$API/organizations/nope/users" -H "$AUTH" -H "content-type: application/json" \
  -d '{"userId":"u1","name":"Тетяна","email":"tetiana@example.com"}'
```

Користувачі й оптимістичне блокування:

```bash
# 201: користувача створено
curl -i -s -X POST "$API/organizations/42/users" -H "$AUTH" -H "content-type: application/json" \
  -d '{"userId":"u1","name":"Тетяна","email":"tetiana@example.com"}'

# 409: той самий email (навіть в іншому регістрі) — спрацював елемент-замок
curl -i -s -X POST "$API/organizations/42/users" -H "$AUTH" -H "content-type: application/json" \
  -d '{"userId":"u2","name":"Інша","email":"TETIANA@example.com"}'

# 422: некоректний email
curl -i -s -X POST "$API/organizations/42/users" -H "$AUTH" -H "content-type: application/json" \
  -d '{"userId":"u3","name":"X","email":"bad"}'

# 200: PUT організації з version=1 -> version стає 2
curl -i -s -X PUT "$API/organizations/42" -H "$AUTH" -H "content-type: application/json" \
  -d '{"name":"Кафедра МПУ","description":"оновлено","version":1}'

# 409: повторний PUT зі старою version=1 (втрачене оновлення запобігнуто)
curl -i -s -X PUT "$API/organizations/42" -H "$AUTH" -H "content-type: application/json" \
  -d '{"name":"Кафедра МПУ","description":"ще раз","version":1}'

# 200: PUT користувача зі зміною email (транзакція: новий замок + звільнення старого)
curl -i -s -X PUT "$API/organizations/42/users/u1" -H "$AUTH" -H "content-type: application/json" \
  -d '{"name":"Тетяна М.","email":"tetiana.m@example.com","version":1}'

# 200: організація разом з користувачами одним Query
curl -s "$API/organizations/42" -H "$AUTH"
```

## 4. Варіант 3: пошук за email через GSI

```bash
# 200: пошук (-G + --data-urlencode правильно кодує '@' і '+')
curl -i -s -G "$API/users" -H "$AUTH" --data-urlencode "email=tetiana.m@example.com"

# 404: такого email немає
curl -i -s -G "$API/users" -H "$AUTH" --data-urlencode "email=nobody@example.com"

# 422: параметр email відсутній
curl -i -s "$API/users" -H "$AUTH"
```

Доказ, що пошук іде через індекс (структура GSI, проєкція, споживання):

```bash
aws dynamodb describe-table --table-name lab5-api-dev \
  --query "Table.GlobalSecondaryIndexes[].{Index:IndexName,Keys:KeySchema,Projection:Projection,Status:IndexStatus}" \
  --output json

aws dynamodb query --table-name lab5-api-dev --index-name GSI1 \
  --key-condition-expression "GSI1PK = :pk" \
  --expression-attribute-values '{":pk":{"S":"EMAIL#tetiana.m@example.com"}}' \
  --return-consumed-capacity INDEXES
```

Демонстрація eventual consistency: створіть користувача й одразу опитуйте пошук (на початку можливий 404, далі 200):

```bash
curl -s -o /dev/null -X POST "$API/organizations/42/users" -H "$AUTH" -H "content-type: application/json" \
  -d '{"userId":"u9","name":"Швидкий","email":"fast@example.com"}'
for i in $(seq 1 10); do
  curl -s -o /dev/null -w "спроба $i: %{http_code}\n" -G "$API/users" -H "$AUTH" --data-urlencode "email=fast@example.com"
  sleep 0.2
done
```

## 5. Доказ: при 401 бізнес-функція не викликалась

```bash
START=$(python3 -c 'import time; print(int(time.time()*1000))')

# 401 — без заголовка Authorization
curl -s -o /dev/null -w "без токена: %{http_code}\n" -X POST "$API/organizations" -d '{}'
# відповідь шлюзу на хибний токен (авторизатор викликається і забороняє)
curl -s -o /dev/null -w "хибний токен: %{http_code}\n" -X POST "$API/organizations" \
  -H "Authorization: Bearer wrong" -d '{}'

sleep 20   # логи Lambda надходять у CloudWatch із невеликою затримкою

echo "--- createOrg (має бути порожньо):"
aws logs filter-log-events --log-group-name /aws/lambda/lab5-api-dev-createOrg \
  --start-time "$START" --query "events[].message" --output text
echo "--- authorizer (запис лише від запиту з хибним токеном; без заголовка — не викликався):"
aws logs filter-log-events --log-group-name /aws/lambda/lab5-api-dev-authorizer \
  --start-time "$START" --query "events[].message" --output text
```

Очікування: у групі `createOrg` за цей інтервал записів немає; запит без заголовка не викликав навіть авторизатор. Фактичний код для хибного токена зафіксуйте зі скріншота (імовірно 403).

## 6. Автотести

```bash
npm test                                         # модульні
API_URL="${API%/}" API_TOKEN="$API_TOKEN" npm run test:integration   # проти стека; скріншот
```

## 7. Cleanup

```bash
osls remove                                      # видаляє стек CloudFormation з усіма ресурсами

# таблицю видалено? Очікується ResourceNotFoundException
aws dynamodb describe-table --table-name lab5-api-dev

# бакет артефактів розгортання (перевірте назву — видаляйте лише свій, коли закінчили роботу з osls у семестрі)
aws s3 ls | grep -i -E "lab5|serverless"
# aws s3 rb s3://<назва-бакета> --force

# групи логів
aws logs describe-log-groups --log-group-name-prefix /aws/lambda/lab5-api-dev \
  --query "logGroups[].logGroupName" --output text | tr '\t' '\n' | \
  while read -r g; do [ -n "$g" ] && aws logs delete-log-group --log-group-name "$g" && echo "deleted $g"; done

# перевірка
aws logs describe-log-groups --log-group-name-prefix /aws/lambda/lab5-api-dev
aws cloudformation describe-stacks --stack-name lab5-api-dev   # очікується: stack does not exist
```

Наступного дня перевірте Cost Explorer та Billing → Free tier: позапланових витрат бути не повинно.
